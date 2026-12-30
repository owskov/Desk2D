import { railIndex, isRail } from '@core/wireRails';
import { editConflict, transferJoinedEdges } from './engine/contourTransfer';
import { displayNorthAngle, updateSheetBars } from '@core/siteSymbols';
import { splitWarnings } from '@core/splitTransfer';
import { resolveSplitPair } from '@parametric/splitPair';
import { withoutSurfaceMarks } from '@core/cutAnnotations';
import { plotScalesForLayout } from '@core/dimLegibility';
import { progress, progressExport, progressPreview } from '@core/progressMetrics';
import { PanelUndo, PanelUndoContext } from './components/panelUndo';
import { classifyActiveCommandCtrlZ, hasInCommandUndoWork } from './engine/commandUndoGuard';
import { DrawingVersions } from './components/DrawingVersions';
import { openedDxfVersion, verifyDrawingSave } from '@export/verifyDrawingSave';
import { hasComplexDxf, preserveComplexDxf, rememberComplexDxf } from '@dxf/preserveComplexDxf';
import { QuickSetup } from './components/QuickSetup';
import { QuickBand } from './components/QuickBand';
import { QUICK_BAND_COMMAND, clearQuickBandHistory, getQuickBandPrefs, noteQuickBandCommand, setQuickBandSuggestions, setQuickBandVisible, subscribeQuickBand } from '@core/quickBand';
import { MyTemplatesList, RecentDrawingsList, recentComparisonTimes, recentTimeText } from './components/RecentDrawings';
import { clearRecentDrawings, copyFileOf, readRecent, recentDrawingsAvailable, recentKindOf, rememberRecentDrawing,
  removeRecentDrawing, subscribeRecentDrawings, COPY_MAX_BYTES, type RecentEntry } from '@core/recentDrawings';
import { RecoveryCard, RecoveryPanel, type RecoveryStatus } from './components/RecoveryPanel';
import { bundleWithout, drawingInfo, drawingsOfRaw, drawingsWithout, labelFor, recoveryRows, recoverySlotVersion, restoredDrawingNames, type RecoveryRow, type RecoveryRowCache } from '@core/recoveryDrawings';
import { deleteRecoveryCopy, listRecoveryCopies, markInstanceAutosaveCleared, rewriteRecoveryCopy, writeRecoveryCopy, type AutosaveLabel } from '@core/instanceAutosave';
import { StartupDrawingChoice } from './components/StartupDrawingChoice';
import { ImportProgress, type DrawingImport } from './components/ImportProgress';
import { drawingFailure, failureToReport, technicalDetail } from './components/DrawingOpenNotice';
import { FileOpenNotice, closedOpenNoticeText, unsupportedOpenLog, type UnsupportedOpen } from './components/UnsupportedFileNotice';
import { classifyOpenFile, withOpenProblem } from './libs/core/openFileType';
import { decodeDrawingText, looksLikeBinaryDwg, looksLikeDxf, utf16ToUtf8 } from './libs/core/drawingSniff';
import { AppMessageNotice } from './components/AppMessageNotice';
import {
  APP_MESSAGES_DISMISSED_STORAGE_KEY,
  dismissAppMessage,
  localDateString,
  parseAppMessages,
  readDismissedAppMessages,
  resolveAppMessageChannel,
  selectAppMessage,
  type AppMessage,
} from '@core/appMessages';
import { subscribeAppMessagesFeed } from '@core/appUpdater';
import { readDxfFile, type DesktopDxf } from '@core/dxfFileRead';
import { DXF_CONFIRM_BYTES } from '@core/dxfPreflight';
import { imageHeightForWidth } from '@core/imageSize';
import { mapSpaceEntities } from '@core/spaceEntities';
import { applyLinetypeToSelection, linetypeChoiceState, linetypeLabel, linetypeSolidReason, withCurrentLinetype } from '@core/linetypeChoice';
import type { LinetypeName } from '@core/types';
import { openLinetypeChoice } from './components/LinetypePicker';
import { isEarlierBuiltinWord, isOwnCommandWord, layerWithArgumentHint, unavailableCommandLines, UNAVAILABLE_TEXT } from '@core/commandWords';
import { isLinetypeWord } from '@core/linetypeWords';
import { type ArrayCreateSpec } from '@core/arrayCreate';
import { useDxfOpenDialog } from './components/DxfOpenDialog';
import { formatScale, readPdfPages, usePdfImportDialog } from './components/PdfImportDialog';
import { inspectPdfForImport } from './libs/export/pdfImporter';
import { readVectorPdf, readVectorSvg } from '@export/vectorImportWorker';
import { checkVectorImportSize } from '@export/vectorImportLimits';
import { cutOutlines, isOutlineFill, missingOutlines } from '@export/cutOutlines';
import { OutlineOffer, useFillPrompt } from './components/FillChoice';
import { applySvgPaint, pdfFillSummary, svgImportHasLosses, svgImportSummary, svgLimitMessage, useSvgImportDialog } from './components/SvgImportDialog';
import {
  createStartupDocument,
  isStartupBlankDrawing,
  isStartupSampleDrawing,
  readStartupPreferences,
  startupTemplateId,
  saveStartupPreferences,
  type StartupPreferences,
} from '@core/startupPreferences';
import { isTrimmedUndoStack, markTrimmedUndoStack, undoExhaustedLine, undoStepsToKeep, undoTrimmedLine } from '@core/undoBudget';
import { isUntouchedStartTab, placeOpenedTab } from '@core/startDrawingTab';
import { agentDrawingTabName, isUntitledDrawingName, nextUntitledDrawingName, untitledDrawingBase } from '@core/untitledDrawing';
import { fileFingerprint, findOpenDuplicate } from '@core/duplicateOpen';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import {
  bumpTestCmdRevision,
  bumpTestDocRevision,
  isMutantActive,
  recordTestAutosaveCommit,
  registerTestHookProviders,
  TEST_HOOKS_ENABLED,
  updateTestBridgeState,
} from '@core/testHooks';
import {
  setSwUpdateSafetyContext,
  subscribeSwUpdate,
  SwUpdateState,
} from '@core/swUpdate';
import { analyzeHatchDensity, bboxCenter, bboxFromRect, bboxSize, DEG2RAD, formatHatchScale, isBBoxValid, Point2D } from '@geom/index';
import {
  acquireInstanceWebLock,
  hasManualDimensionText,
  matchUnitNotice,
  allocateUniqueTableHandle,
  applyAppUpdate,
  applyUnitChange,
  DESK2D_CHANGELOG_URL_DA,
  DESK2D_CHANGELOG_URL_EN,
  openAllowedUpdateUrl,
  type ApplyAppUpdateOptions,
  applyDynamicGripAction,
  applyEntityGripMove,
  AppUpdateMode,
  AppUpdateState,
  AUTOSAVE_INDEX_KEY,
  BlockDefinition,
  blockReferencesTarget,
  symbolUnitScale,
  boundsOfEntities,
  buildOneShotGapFill,
  formatGapDistance,
  formatGapNumber,
  maxLeakGapForUnits,
  insertFillInDrawOrder,
  CadAssociationExt,
  CadDocument,
  CadEntity,
  PlotAreaChoice,
  CadUnit,
  CameraState,
  triggerRibbonAppUpdateAction,
  MAX_CAMERA_ZOOM,
  MIN_CAMERA_ZOOM,
  clampModelZoom,
  extentsCamera,
  CapturedSourceFile,
  enforceCapturedSourceBudget,
  checkForAppUpdates,
  classifyEntitySizeBucket,
  cloneEntity,
  cloneEntitySetWithRemap,
  applyAnnotationScale,
  createBlankDocument,
  createFloorPlanSample,
  createHoleCalloutDimensions,
  type HoleCountNotice,
  createId,
  createMechanicalFlangeSample,
  createTemplateDocument,
  type DrawingTemplateId,
  formatTemplateSetupNotice,
  getActiveAnnotationScale,
  getDrawingTemplate,
  isDrawingTemplateId,
  isSampleTemplateId,
  updateAssociativeArray,
  upsertDimStyle,
  createWBlockDocument,
  getWBlockModelSpaceAttDefs,
  createXrefWithLinetypes,
  DEFAULT_APP_PROMPT_SUPPRESSED_KEY,
  DEFAULT_DRAWING_FORMAT_STORAGE_KEY,
  DefaultDrawingFormat,
  DesktopNudgeController,
  disableResultFeedback,
  markResultFeedbackAnswered,
  markResultFeedbackShown,
  notePdfExportOutcome,
  onResultFeedbackTask,
  recordResultFeedbackTask,
  RESULT_FEEDBACK_PENDING_TTL_MS,
  deleteLargeAutosaveIdb,
  getAppUpdateState,
  initAppUpdater,
  notifyLoopbackLauncherAvailable,
  setAppUpdateMode,
  setAppUpdateSafetyContext,
  setAppUpdateTelemetryConsent,
  setAppUsageCounterEnabled,
  recordUsageCommand,
  recordUsageContextSnapshot,
  recordUsageFileExport,
  recordUsageFileOpen,
  recordUsageFriction,
  recordUsageWorkflowDone,
  recordUsageWorkflowOpen,
  resolveDialogDownloadWorkflow,
  formatPlotScaleLabel,
  type UsageInputSource,
  type UsageWorkflowId,
  skipAvailableAppUpdate,
  subscribeAppUpdate,
  syncAppUsageCounterEnabledFromStorage,
  syncSwUpdateToAppUpdater,
  detachOwnAutosaveForRecovery,
  detachOwnLargeAutosaveIdb,
  basenameFromPath,
  desktopSaveLimit,
  DimStyle,
  documentBBox,
  downloadBlob,
  downloadBlobFile,
  refreshSaveBinding,
  fileSaveOrigin,
  bindOpenedDrawing,
  type SaveOrigin,
  DrawingSettings,
  type UnitChangeOptions,
  DwgCompareResult,
  enterBlockEditorSession,
  describeBlockContents,
  getBlockEditorFieldWarning,
  extractDroppedFiles,
  FileAssociationStatusResponse,
  formatDrawingFileName,
  freezeNonDefaultTableHandles,
  getOrCreateInstanceId,
  getTauriInvoke,
  hasFileDragPayload,
  heartbeatInstance,
  ImageEntity,
  INSTANCE_AUTOSAVE_PREFIX,
  isEntityLocked,
  isEntityVisible,
  isolateLayerDoc,
  isHeavyAutosaveDoc,
  getEffectiveRibbonTabs,
  getRibbonTabLabel,
  hasVisibleRibbonLocation,
  HIDDEN_RIBBON_TABS_STORAGE_KEY,
  isCommandStartRejected,
  isCommandVisibleInUi,
  getFeatureSpec,
  getPreviewGateForCommand,
  type FeatureGroupSpec,
  isFeatureEnabled,
  isReservedDashLayerToken,
  dashCommandName,
  closePolylineGap,
  formatJoinGapValue,
  isJoinableEntity,
  joinEntities,
  measureNearestOpenGap,
  measureSelfCloseGap,
  suggestClosestCommands,
  suggestJoinGapTolerance,
  Layer,
  LAYER_HANDLE_PREFIX,
  layerDeleteToZero,
  setAllXrefLayers,
  setXrefLayerProps,
  xrefLayerGroups,
  planXrefReloads,
  XREF_LAYER_UNCHANGED_NOTE,
  xrefHasLayer,
  layerMerge,
  layerContent,
  layerDeleteForce,
  layerMakeCurrent,
  FREEZE_CURRENT_REFUSED,
  hiddenCurrentLayerNote,
  layersStructurallyEqual,
  LayoutConfig,
  LEGACY_AUTOSAVE_KEY,
  listRecoverableAutosaves,
  LIVE_INSTANCES_KEY,
  makeBaseProps,
  mmPerUnit,
  MAX_CAPTURED_SOURCE_BYTES,
  NamedView,
  normalizeFileAssociationStatus,
  describeFileAssociationOutcome,
  OsnapModes,
  pickBestEntity,
  restoreLayerState,
  saveLayerState,
  ParametricConstraint,
  preserveViewLayerFlags,
  queryWebLockLiveIds,
  COMMAND_LEARNING_HINTS_STORAGE_KEY,
  readCommandLearningHints,
  COMMAND_COMMA_STORAGE_KEY,
  imperialSpaceSplitHint,
  isImperialUnits,
  isRestoreOnRefusalLine,
  draftingToggleLogLines,
  extractTrackingGuideAnchor,
  isSinglePastedValue,
  type SnapResult,
  type TrackingGuideAnchor,
  formatCommaPoint,
  formatDecimalDistanceNote,
  readCommandCommaMode,
  suggestCommaHintExamples,
  withTypedCommaMode,
  writeCommandCommaMode,
  setActiveInputUnits,
  spaceSplitFraction,
  type CommaReading,
  type TypedCommaMode,
  readDefaultDrawingFormat,
  readHiddenRibbonTabs,
  readLiveInstances,
  readShowPreviewFeatures,
  readSuppressDefaultAppPrompt,
  readFileAssocSelection,
  writeFileAssocSelection,
  RibbonTabId,
  readUpdateTelemetryConsent,
  readUsageCounterEnabled,
  buildAppWindowTitle,
  applyAppWindowTitle,
  UPDATE_TELEMETRY_CONSENT_STORAGE_KEY,
  USAGE_COUNTER_ENABLED_STORAGE_KEY,
  reconcileLiveInstancesWithLocks,
  recordDiagnosticCommand,
  recordDiagnosticError,
  subscribeDiagnosticErrors,
  createErrorReportPromptGate,
  buildErrorReportDescription,
  DiagnosticErrorEntry,
  type AnyRecoverableAutosave,
  readAutosaveRawText,
  pruneStalePolylineTopologyConstraints,
  releaseInstanceAutosave,
  reloadXrefEntity,
  remapDynamicVisibilityIndices,
  resolveCommandName,
  readUserAliases,
  writeUserAliases,
  mergeAliases,
  entityBBox as entityBBoxForReveal,
  resolveDrawingFileFormat,
  readPure2DImports,
  writePure2DImports,
  countDocumentZ,
  flattenDocument2D,
  AppLanguage,
  SUPPORTED_APP_LANGUAGES,
  appLanguageTag,
  getAppLanguageInfo,
  getAppLocaleRevision,
  getLoadedHelpLocale,
  isAppLanguageLoaded,
  loadAppLanguage,
  loadHelpLocale,
  readAppLanguage,
  subscribeAppLocale,
  trFmt,
  trUi,
  tryParseAppLanguage,
  createPdfUnderlayEntity,
  powerTrimAlongStroke,
  purgeDocument,
  refreshLiveWorksheet,
  refreshGroupedPartsLists,
  rotateInstanceId,
  routeAndProtectActiveTrace,
  saveBlockEditorSession,
  shouldPromptForDefaultApps,
  SHOW_PREVIEW_FEATURES_STORAGE_KEY,
  TableEntity,
  translateEntity,
  tUi,
  formatUi,
  unmarkLiveInstance,
  wouldCreateBlockCycle,
  writeCommandLearningHints,
  writeDefaultDrawingFormat,
  writeHiddenRibbonTabs,
  writeLargeAutosaveIdb,
  scheduleLargeAutosaveIdbWrite,
  runLargeAutosaveIdbWrite,
  writeShowPreviewFeatures,
  writeSuppressDefaultAppPrompt,
  ACADEMY_MODE_STORAGE_KEY,
  isAcademyIgnoredCommand,
  isAcademyModeActive,
  pickAcademyFilm,
  readAcademyMode,
  writeAcademyMode,
  writeAcademyPanelCollapsed,
  findTableName,
  fitIncomingTableNames,
  sameTableName,
  type HelpVideoTutorial,
  nothingToPrintLine,
  nothingToPrintText,
  openLayersLabel,
  sheetPrintsNothing,
  ACADEMY_PANEL_WIDTH_STORAGE_KEY,
  ACADEMY_VIEW_STORAGE_KEY,
  academyCollapsedAfterCommand,
  academyCollapsedAtStart,
  academyPopOutWouldCover,
  clampAcademyPanelWidth,
  readAcademyManualCollapsed,
  readAcademyPanelWidth,
  readAcademyView,
  recordUsageAcademy,
  writeAcademyPanelWidth,
  writeAcademyView,
  type AcademyPointer,
  type AcademyView,
  type HelpVideoOpenResult,
  attributeDefaultValues,
  computeUnsavedCloseState,
  createWindowCloseController,
  type UnsavedWindowTab,
  type WindowCloseController,
  type WindowClosePromptState,
  blockEntitiesInUcs,
  dialogPointFromWorld,
  dialogPointToWorld,
  dialogRotationToWorld,
  ucsRotation,
  newCopyValues,
  splitBlockSource,
  writeAskEachCopy,
  asPlainIsoCopy,
  isoCutNotice,
  isoLinkDisplayText,
  isoLinkShowsOnDrawing,
  isoLinkText,
  syncIsoLinks,
  compareDocInUnits,
} from '@core/index';
import { pdfUnderlaysInDrawing } from '@core/pdfUnderlayExchange';
import { fillLinkedImages, imageFileName, isPictureFileName, linkedImageNames, matchBatchPicturesForDoc, matchLinkedImageTarget, missingImageFiles, pictureFileKey, pictureMimeType, planOpenTogether, unmatchedBatchPictures } from '@core/imageExchange';
import { previewGateButtonLabel, previewGateLogLine, previewGateSummary } from '@core/previewGate';
import { doubleClickEditFor, type DoubleClickEdit } from '@core/doubleClickEdit';
import { prepareImportedScene } from './libs/core/entityOps';
import {
  collapseUndoSessionSnapshots,
  formatCopyUndoLabel,
  moveRedoNameToUndo,
  moveUndoNameToRedo,
  nameUndoStep,
  resolveCommandUndoLabel,
  undoStepName,
} from './libs/core/undoStepLabels';
import { dwg2018Copy, editableCopyFormats, serializeDrawingDwg } from './libs/export/drawingDwg';
import { productionDataDropped } from './libs/cam/productionExchange';
import { releasedWireConnections } from './libs/core/wireNetExchange';
import { arrayEditLogs } from '@core/arrayEditLog';
import { parseDwg, writeDwgR2000WithReport, describeLayoutViewportReport, describeBlockMetaDropped } from '@dwg/index';
import {
  DxfImportCancelledError,
  DxfImportTooLargeError,
  parseDxfBytesAsync,
  parseDxfBytesWithStats,
  dxfLosses,
  inspectDxfExport,
  summarizeDxfExportSimplifications,
  writeDxf,
  writeDxfBlobAsync,
} from '@dxf/index';
import {
  hasHeapRoomToApplyImport,
  isJsHeapNearLimit,
  isSaveTooLargeError,
  readJsHeapUsage,
  relieveJsHeap,
} from '@core/memoryGuard';
import { estimateExpandedLeaves, pruneDocumentSceneIndexCache } from '@core/spatialIndex';
import { autosaveRevisionsOf, recordAutosavedRevisions, applyDrawingSave, canCloseSavedTabs, type DrawingSave } from '@core/tabSaveState';
import { dialogTabCheck, discardMatchesQuestion, type DialogOwner } from '@core/tabTargets';
import { changesSavedContentWithoutUndo, fileWriteSeq, matchesSavedCopy, withConfirmedCopy, withSavedCopies, type SavedDrawingCopy } from '@core/savedDrawing';
import { duplicatePendingBlockText } from '@core/saveExportText';
import {
  applyUnlinkedDimensionLinks,
  clearLastUnlinkedDimEdit,
  clearUnlinkedDimBannerSuppression,
  getLastUnlinkedDimEdit,
  trackUnlinkedDimensionsInPatch,
  linkDimensionsActionLabel,
  markUnlinkedDimBannerSuppressed,
  shouldShowUnlinkedDimBanner,
  unlinkedDimsBannerText,
  unlinkedDimsLinkedHistoryLine,
  unlinkedDimsLinkedText,
  type UnlinkedDimEditAnalysis,
} from '@core/unlinkedDimensionGuard';
import {
  BatchExportFormat,
  BatchPdfConfig,
  BrowserDirectoryHandle,
  buildBatchFormatZip,
  buildBatchPdfExport,
  buildSaveAllArtifacts,
  saveAllDwgLossFiles,
  withSaveAllF2dCopies,
  supportsSaveToDirectoryPicker,
  buildSaveAllZip,
  cloneDocumentForDuplicateTab,
  createETransmitPackage,
  deserializeAutosaveProject,
  deserializeProject,
  deserializeTemplate,
  instantiateTemplateDocument,
  exportDocumentToPdf,
  computeTiledPdfGrid,
  buildSvgFile,
  readSvgPurpose,
  readSvgTextToLines,
  svgTextInDrawing,
  writeSvgPurpose,
  writeSvgTextToLines,
  type SvgFileOptions,
  importAiToCadDocument,
  importSvgToCadDocument,
  parsePdfPagesForUnderlay,
  sanitizeDrawingBaseName,
  SaveAsFormat,
  serializeDrawingBlobForFormat,
  serializeDrawingForFormat,
  collectChunksToBlob,
  collectChunksToBlobNow,
  MAX_REOPENABLE_TEXT_CHARS,
  serializeAutosaveChunks,
  serializeProjectBlob,
  serializeProject,
  serializeProjectCanonical,
  serializeTemplate,
  summarizePdfExportSimplifications,
  writeArtifactsToDirectory,
} from '@export/index';
import { DrawingZipError, MAX_DRAWING_ZIP_BYTES, MAX_DRAWING_ZIP_UNPACKED_BYTES, readDrawingZip } from '@export/drawingZip';
import { exportShareableRedlineHtml, healSmartWallOpenings, importRedlinesToTrace, rerouteConnectedWires, type StandardPartKind } from '@niche/index';
import {
  type ConstraintKind,
  CONSTRAINT_SOLVE_TOLERANCE,
  computeSolveScope,
  evalParamExpr,
  hasCollapsedConstrainedEntity,
  hasCollapsedEntityGeometry,
  pruneOrphanedConstraints,
  countRulesUsing,
  rulesRemovedLogs,
  repairDimensionVertexRefs,
  resolveCoincidentPointIndices,
  isPointFix,
  isWholeEntityFix,
  joinedAngleReference,
  movesPinnedPoint,
  restoreFixedEntityGeometry,
  resolveGeometryEditRollback,
  resolveParameters,
  solveConstraintsSafe,
  anchorsForConstraints,
  closeCornerForCoincident,
  constraintKindName,
  describeConstraint,
  explainConstraintFailure,
  paramMsg,
  syncAssociativeDimensions,
  syncAssociativeHatches,
  rebindAssociativeRefsAfterClosePolyline,
  dimensionValueMustBePositive,
  makeDimensionDriven,
  makeDimensionDriving,
  normalizeSketchExpression,
  trySketchDimensionValue,
  updateRuleKeepingCorners,
  sketchDimensionConstraint,
  sketchDimensionGripTarget,
  sketchGripAnchor,
  planBoundGrip,
  largestShift,
  type MinimalChangeAnchors,
  type InteractiveConstraintPickSpec,
} from '@parametric/index';
import { evaluateTableFormulas, HostHistoryState, installScriptRunInputGuard, loadStartupLisp, runAutoLisp, UndoControlMode } from '@scripting/index';
import { convertSketchDimsToDimensions, planSketchDimConversion, sketchDimConversionMessage, sketchDimSkipNote } from './libs/parametric/sketchDimExport';
import { screenToWorld, type UxCanvasOverlay } from '@renderer/index';
import {
  ActiveCommandState,
  applyDraftingToggle,
  clearCommandPointModifier,
  CommandActionResult,
  CommandPointMeta,
  createBlockPickCommandState,
  createConstrainPickCommandState,
  createDialogPickCommandState,
  createPlaceBlockCommandState,
  applyPlaceBlockFieldValues,
  PLACEBLOCK_FIELD_VALUES,
  createPlaceTableCommandState,
  rescalePlaceBlockState,
  createPlaceEntitiesCommandState,
  isCommandTextStep,
  type PlaceEntitiesRequest,
  DRAFTING_TOGGLE_COMMANDS,
  invalidateLengthenState,
  commandEscapeSummary,
  escapeFirstPick,
  handleCommandStroke,
  type HatchGapRepairOffer,
  type JoinGapRepairOffer,
  startCommand,
  recordRepeatingCommandStep,
  redoInActiveCommand,
  switchPlaceBlockSymbol,
  syncCommandStateWithDoc,
  undoActiveCommand,
} from './engine/commandRunner';
import { handleCommandInputInSpace, handleCommandPointInSpace, resultInSpace, runsOnSheet, sheetGripMove, startCommandInSpace } from './engine/paperCommands';
import { activePaperLayout, paperPatch, paperSpaceView } from '@core/paperSpaceView';
import { startSmartDimPick } from './engine/smartDim';
import { nextEraseBuffer, restoreErased, type EraseBuffer } from './engine/eraseBuffer';
import { createUnderlayPlacementState, isUnderlayPlacement, queueUnderlayPlacement, type UnderlayCommand, type UnderlayTemplate } from './engine/underlayPlacement';
import { pointStyleAfterHistoryStep } from './engine/pointStyleCommand';
import { isAngleInputStep } from './engine/angleInput';
import {
  applyRoomTagIncludeNeighbor,
  createWireTablePlacementState,
  resolveInterruptingCommand,
  roomTagStateAfterIncludeNeighbor,
} from './engine/symbolDomainCommands';
import { createNestRemnantPickState, NEST_REMNANT_CMD, NEST_REMNANT_FROM_DIALOG } from './engine/nestRemnantCommand';
import {
  inspectNestExport,
  hasNestedParts,
  nestAppliedNotice,
  nestAppliedSummary,
  nestExportQuestionText,
  nestExportSheetsLabel,
  nestExportWarning,
  nestSavedWholeNotice,
  nestSheetsExportedLog,
  nestSheetsLeftOutNotice,
  nestSheetsOnlyDoc,
  resolveNestBatchSources,
  type NestBatchAnswer,
  type NestExportChoice,
  type NestExportInfo,
} from './libs/cam/nestExport';
import { camAddedHolesText, camMissingKerfText } from './components/camStudioText';
import { nestRunsInDrawing } from './libs/cam/nestReplace';
import {
  nestSheetsStaleKerf,
  sheetCutFile,
  refreshStaleKerfToolpaths,
  staleKerfFileText,
  staleKerfRefreshLabel,
  staleKerfRefreshedLog,
  type KerfRefreshResult,
} from './libs/cam/kerfCutFile';
import type { NestAgainRequest } from './libs/cam/nestAgain';
import { isoLinkAction, isoLinkBlockedManage } from './engine/isoLinkCommands';
import {
  applySuperHatchFill,
  conflictResolveState,
  createSuperHatchFillState,
  createSuperHatchItemPickState,
  DIRECT_DIM_CONSTRAINT_NAMES,
  DIRECT_GEOM_CONSTRAINT_NAMES,
  refreshGradientState,
} from './engine/v3Commands';
import { annotationLayerFor, cancelPlaceEntities, createVerbFirstPickState, PLACE_ENTITIES_CMD, tableLayerFor } from './engine/annotatePlacement';
import { createPastePlacementState, PASTE_PLACE_CMD, PASTEORIG_SAME_DRAWING, type PastePlacement } from './engine/pastePlacement';
import {
  buildArrayCreationWithLinks,
  collectClipboardLinks,
  remapClipboardAttachments,
  type ClipboardLinks,
} from './engine/copySelection';
import { gapMarksStale, joinOpenEndMarkers, withoutGapMarks } from './engine/hatchGapMarks';
import { clearDialogDraft, stashDialogDraft } from './components/dialogDrafts';
import { createXrefPlaceState, type WBlockRequest } from './engine/blockXrefCommands';
import type { ScriptPlotRequest } from './engine/scriptDashPlot';
import { createPlaceEntitiesState, sheetCommandCancelResult, SHEET_PAPER_SPACE_SAFE_COMMANDS } from './engine/sheetCommands';
import { Ribbon } from './components/Ribbon';
import { batchSelectionIsCurrent, batchSource, drawingTabLabels, type BatchSource } from './components/batchSelection';
import {
  BatchExportDialog,
  CloseAllConfirmDialog,
  FileTabSummary,
  NewTemplateMenu,
  RenameDrawingDialog,
  SaveAsDialog,
  TabActionMenu,
  WindowCloseConfirmDialog,
} from './components/FileActionsDialogs';
import { SvgExportDialog } from './components/SvgPurposeChoice';
import { CadCanvas } from './components/CadCanvas';
import { CompareResultsPanel, compareSessionOverlay, type CompareSession } from './components/CompareResultsPanel';
import type { CompareFileFacts } from '@core/compareOrder';
import { newPaperSheet } from '@core/paperSheet';
import { SheetViewContext, useSheetView } from './components/SheetViewport';
import { PropertiesPanel } from './components/PropertiesPanel';
import { LayerManager } from './components/LayerManager';
import { DockHeaderControls, SidePanelEdgeRail, useSidePanelAutoHide } from './components/DockChrome';
import {
  readSidePanelLayout,
  writeSidePanelLayout,
  edgeTabsForSide,
  resolveSidePanelPinned,
  type SidePanelId,
  type SidePanelLayout,
} from '@core/sidePanelLayout';
import { MY_BLOCK_ID_PREFIX, requestSymbolLibraryCategory, SymbolPalettePanel } from './components/SymbolLibraryPanel';
import { currentMyBlocks } from './components/useMyBlocks';
import { applySave, entryFromDrawing, fetchUnits, insertConflicts, planBlockImport, planSave, prepareInsert, readMyBlocks, writeMyBlocks, type MyBlockEntry } from '@export/myBlocks';
import { isToolPanelId, type ToolPanelId } from './components/ToolDock';
import { QuickCalcPanel, ToolDockHost } from './components/Wave1ToolPanels';
import { dispatchWorkerOrFallback } from '@core/workerPool';
import { auditOutcome, cutPathCounts } from './libs/laser/auditCutPaths';
import { CommandOutcomeBar, type CommandOutcomeAction, type CommandOutcomeBanner } from './components/CommandOutcomeBar';
import {
  hasOutcomeDetailsTextSelection,
  outcomeAfterActiveCommandChange,
  outcomeAfterCanvasClick,
  outcomeAfterCommandStart,
  outcomeAfterCommandStep,
  outcomeAfterCommandSuccess,
  outcomeAfterEscape,
} from '@core/commandOutcomePolicy';
import { AcademyPanel } from './components/AcademyPanel';
import { ConfirmDialog, type ConfirmDialogRequest } from './components/ConfirmDialog';
import { commandStepCommaRole, resolveCommandComma } from './engine/commandStepComma';
import { LayerDeleteDialog, type LayerDeleteRequest } from './components/LayerDeleteDialog';
import { layerDeleteResultLine, layerMoveResultLines, unchangedXrefLines } from './engine/layerDeleteCommand';
import { CommaChoiceDialog } from './components/CommaChoiceDialog';
import { useWorkspaceLayout, WORKSPACE_WIDE_MIN_PX } from './hooks/useWorkspaceLayout';
import { useCompareOpen } from './hooks/useCompareOpen';
import { wblockLossCount, wblockRules } from '@core/wblockRules';
import { parametricLossNote, batchNotice, browserDownloadNote, copyWarning, dxfExportNotes, dwgLossQuestion, dwgLossQuestionFiles, foreignDwgNote, interruptedSave, isExactPaletteNote, isPalette, othersNearestNote, saveAllError, saveDetail, dwgLossQuestionWithLinks, dxfLossQuestion, dxfLossQuestionFiles, withDxfLossText, type DxfLosses } from './libs/export/saveNotice';
import {
  buildDwgExportFeedback,
  buildDxfExportFeedback,
  buildPdfExportFeedback,
  buildSaveAsFeedback,
  buildSvgExportFeedback,
  buildPlotPdfFileName,
  quickExportCopyOrigin,
  suggestQuickExportFileName,
} from './libs/export/exportFeedback';
import { fitDockedCamera, boundsToPaddedWindow, fitWindowInCurrentCanvas } from './libs/ui/fitAroundPanels';
import { newPartBounds, partNeedsWholeView, takeWholePartHint, wholePartTarget, type PartBox } from '@core/wholePartHint';
import { installMouseFocusMarker, isMouseFocusedPanelControl, isPanelButton } from './libs/ui/mouseFocus';
import { historyJoin, historyLine, historyLineCount, historyPart } from '@core/historyMessage';
import { DIM_LAYER_MOVED, DIM_LAYER_MOVED_ONE, DIM_LAYER_MOVE_REFUSED, moveToLayer, newDimensionIdsOnLayer, shouldShowDimLayerOutcome } from '@core/annotationLayer';
import { lockedRefusalLine, lockedSkippedLine, splitLocked, unlockedLayersLine, unlockLayers, type LockedSplit } from '@core/lockedLayers';
import { commandHistoryLine, drawingCounts, languageSwitchedLine, purgeFoundText } from '@core/commandDisplay';
import { languageUnavailableNotice, rememberLanguageForOffline, startupLanguageUnavailableNotice } from '@core/localeOffline';
import { openReplacementsLine, pastedReplacementsLine, pasteNameCaseParts, type OpenReplacements } from '@core/openReplacements';
import { blockClipOpenNote } from '@core/blockClip';
import { addPastedTables, collectCopyTables } from '@core/pasteTables';
import { ScriptConsolePanel, SCRIPT_EXAMPLES, diffDrawing, type ScriptBuffer, type ScriptLang } from './components/ScriptConsolePanel';
import {
  AiAssistantPanel,
  type ApplyAgentDocumentRequest,
  type ApplyAgentDocumentResult,
} from './components/AiAssistantPanel';
import { AgentConnectDialog, type AgentWindowStatus } from './components/AgentConnectDialog';
import type { AgentTabView, DesktopMcpHostDeps } from './libs/agent/desktopMcpHost';
import { CommandBar, type CommandBarActions, type CommandBarSubmitOrigin } from './components/CommandBar';
import { isPlacementWord, placementInput, placementPrefix, type PlacementKey, type PlacementTyping } from './components/placementTyping';
import { clearHistory, commitHistory, requestFollow, type LogOrigin } from './components/commandHistory';
import { addPaperSheet, copySheet, moveSheet } from '@core/sheetOrder';
import { StatusBar } from './components/StatusBar';
import { shouldDismissMenusOnCommand } from './components/statusBarMenus';
import { UiLanguageProvider } from './components/UiLanguageContext';
import { DesktopAppNudge } from './components/DesktopAppNudge';
import { ResultFeedbackPrompt, type ResultFeedbackCloseReason } from './components/ResultFeedbackPrompt';
import { FloatingCardSlot } from './components/FloatingCardSlot';
import { guessedSheetPapers } from '@dxf/sheetPaper';
import { hasLaserFileExtras, hasLaserGeometry, hasPotentialOpenPaths, laserFileExtras, laserDxfDocument, laserFileDocument, laserLayerOptions, type LaserFileExtras } from '@dxf/laserFile';
import { laserSelection, type LaserCount } from '@dxf/laserSelection';
import { laserQuestion } from '@dxf/laserQuestion';
import { ActiveDialog, type BlockCreateDraft, Dialogs, type ModalDialog, type MTextDraft } from './components/Dialogs';
import { bindPlotMemory, PlotChoiceMemory } from '@core/plotChoices';
import { ContextFeedbackHost } from './components/ContextFeedback';
import { interceptFeedbackDismiss } from './components/feedbackDismissGuard';
import {
  clearCliHint,
  clearRibbonHighlight,
  notifyActiveCommandChanged,
  notifyModalStateChanged,
  setCommandLearningEnabled,
  triggerCliRibbonSpotlight,
} from './components/commandLearningStore';
import { V4StudioDialog, type V4StudioTab } from './components/V4Dialogs';
import { CamStudioDialog, type CamStudioScope } from './components/CamStudioDialog';
import { V5StudioDialog, type V5StudioTab } from './components/V5Dialogs';
import { NestingDialog } from './components/NestingDialog';
import { EngraveDialog, type EngravePreferences } from './components/EngraveDialog';
import { createEngravePlaceState, ENGRAVE_PLACE_COMMAND } from './engine/engraveCommands';
import { SplitPartsDialog } from './components/SplitPartsDialog';
import { LaserCleanupDialog } from './components/LaserCleanupDialog';
import { LC_STUDIO, lcText } from './libs/laser/laserCleanText';
import { AiToLaserDialog } from './components/AiToLaserDialog';
import {
  externalPasteDoneMessage,
  externalPasteFailedMessage,
  externalPasteMessage,
  payloadFromDocument,
  readPasteEventData,
  isOwnCopyOnClipboard,
  choosePasteSource,
  ownCopyClipboardText,
  type ExternalPasteContent,
  type ExternalPasteText,
} from '@core/externalPaste';
import { UNIT_NAMES, clipboardUnitsOf, planPasteUnits, scalePayloadForUnits, type ClipboardUnits } from '@core/pasteUnits';
import {
  clipboardLinetypesOf,
  collectLinetypeKeys,
  PASTE_LINETYPE_NOTE,
  planPasteLinetypes,
  withPastedLinetypes,
  XATTACH_LINETYPE_NOTE,
  type ClipboardLinetypes,
} from '@core/linetypePatterns';
import { dxfTooLargeText, errorReportOfferText } from '@core/openErrorText';
import { trBi } from '@core/i18n';
import { isLaserPreparedDoc, LASER_STUDIO_LABEL } from './libs/laser/laserPrepared';
import { groupInfoOf, pastedGroupInfo, tidyGroups } from '@core/drawingGroups';

/** The download check banner (F4), from the app.history catalog keys. */
const downloadText = (english: string, name: string, lang: AppLanguage) =>
  formatUi(tUi('app.history::' + english, lang, english), { name });

/** A save that keeps the protected original: what happened and what to do (tekstfejl-samlekort-2 item 13). */
const ORIGINAL_PROTECTED = 'The original file is protected, so it is not overwritten. Choose a new name to save a copy.';

/**
 * A plain browser download waiting for the user to confirm that the file arrived. Kept as plain data: a stored
 * callback would keep its whole render, and with it drawings closed meanwhile, in memory.
 */
interface PendingDownload {
  id: number;
  saveAsFeedback?: ReturnType<typeof buildSaveAsFeedback>;
  /** Only a lossless Save As can rebind the tab, and only at the revision the user downloaded. */
  renameBase?: string;
  notice: string;
  wholeTab?: boolean;
  saves: DrawingSave[];
  /** The drawing each save wrote, by tab id: a confirmation still counts when later edits are undone. */
  docs: Map<string, CadDocument>;
  /** File-write counter right after the download. */
  writeSeq: number;
  progress?: Parameters<typeof progress>[0];
}
/** The files Open… offers in the browser's own dialog (the same as the classic file input below). */
const OPEN_FILE_EXTENSIONS = ['.dwg', '.dxf', '.pdf', '.ai', '.svg', '.dwt', '.f2dt', '.f2d', '.json', '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp'];

interface DownloadToVerify {
  tabId?: string;
  wholeTab?: boolean;
  detail?: string;
  /** seneste-filer-web: a file of this name was downloaded before, so the browser may number this one. */
  numbered?: string;
  renameBase?: string;
  saves: DrawingSave[];
  docs: Array<[string, CadDocument]>;
  progress?: Parameters<typeof progress>[0];
  /** Replaces the standard question, e.g. when some drawings of the download were copied with conversions. */
  notice?: string;
}

// Both the file picker and a verified browser download may give the drawing a new name.
const applySaveAs = (tab: DocTabState, receipt: DrawingSave, name: string, saveOrigin: SaveOrigin): DocTabState => {
  const next = applyDrawingSave(tab, receipt);
  if (next === tab) return tab;
  const block = tab.beditSession;
  return {
    ...next, saveOrigin, userNamed: true, doc: { ...tab.doc, name },
    beditSession: block ? { ...block, savedDoc: { ...block.savedDoc, name } } : block,
  };
};

/** The save keys without the drawing itself. */
function lightDrawingSave(save: DrawingSave): DrawingSave {
  const { tabId, dirty, editRevision, sourceFileName, beditSession } = save.snapshot;
  return { ...save, snapshot: { tabId, dirty, editRevision, sourceFileName, beditSession: beditSession?.dirty ? { dirty: true } : null } };
}

/** xref-lag-i-laglisten-01: the Xref file picker reloads every Xref (»Reload all«), not one. */
const RELOAD_ALL_XREFS = '\u0000all-xrefs';
/** A DXF import shows its progress banner (with Cancel) only once it has run this long. */
const IMPORT_BANNER_DELAY_MS = 300;

interface BeditTabSession {
  historyId: symbol;
  closeConfirm?: boolean;
  blockName: string;
  savedDoc: CadDocument;
  basePoint: Point2D;
  fields: NonNullable<ReturnType<typeof enterBlockEditorSession>>['fields'];
  undoStack: CadDocument[];
  redoStack: CadDocument[];
  undoGroupStarts: number[];
  undoMarks: number[];
  undoControl: UndoControlMode;
  undoAuto: boolean;
  lastErased: EraseBuffer | null;
  dirty: boolean;
}

const EMPTY_ID_SET: ReadonlySet<string> = new Set();
const ENABLE_AI = typeof __FREE2DCAD_ENABLE_AI__ !== 'undefined' ? __FREE2DCAD_ENABLE_AI__ : true;
const ENABLE_MCP = typeof __DESK2D_ENABLE_MCP__ !== 'undefined' ? __DESK2D_ENABLE_MCP__ : true;
const LocalAgentPanel = ENABLE_MCP ? React.lazy(() => import('./components/LocalAgentPanel')) : null;
const LOCAL_CHAT = ENABLE_MCP && Boolean(getTauriInvoke());
// A long .scr runs in slices: while it runs, keys, paste and drops never reach the drawing (script-lang-koersel-01).
// Installed at load, so it comes before every other key handler.
if (typeof window !== 'undefined') installScriptRunInputGuard(window);
/**
 * The engine of an AI-agent window (`desk2d --mcp-worker`) is started once per page; it reaches the
 * current React state through this bridge, which every render refreshes.
 */
type AgentWindowBridge = Omit<DesktopMcpHostDeps, 'invoke' | 'appVersion' | 'windowVisible'> & {
  /** Swap the untouched start drawing for an empty one before the agent starts. */
  prepareAgentWindow(): void;
};
const agentWindowBridge: { current: AgentWindowBridge | null; started: boolean } = { current: null, started: false };
const APP_VERSION = typeof __FREE2DCAD_APP_VERSION__ !== 'undefined' ? __FREE2DCAD_APP_VERSION__ : '1.0.0';

/** Keeps `ref` pointing at `run` until it settles (errors included), unless a newer run replaced it. */
/**
 * gendan-varig-kopi-01: shown once when the durable (IndexedDB) recovery copy cannot be written. localStorage still
 * keeps a copy for a closed tab or F5, but the browser writes it to disk up to a minute later.
 */
const NO_DURABLE_COPY_NOTICE =
  'This window cannot keep a crash-safe recovery copy (private window, or storage blocked or full). If the browser or PC crashes, up to a minute of work can be lost: save often (Ctrl+S).';

function trackSettling(ref: { current: Promise<unknown> | null }, run: Promise<unknown>): void {
  const tracked: Promise<unknown> = run
    .catch(() => undefined)
    .finally(() => {
      if (ref.current === tracked) ref.current = null;
    });
  ref.current = tracked;
}

function withEraseBuffer(tab: DocTabState, lastErased: EraseBuffer | null): DocTabState {
  return tab.beditSession
    ? { ...tab, beditSession: { ...tab.beditSession, lastErased } }
    : { ...tab, lastErased };
}

interface DocTabState {
  example?: boolean;
  tabId: string;
  doc: CadDocument;
  /** Original opened/saved filename including extension (e.g. `Plan.dwg`, `Plan.dxf`, `Plan.f2d`). */
  sourceFileName?: string;
  saveOrigin?: SaveOrigin;
  /**
   * The untouched file this tab was opened from (bytes kept for opt-in feedback attachment).
   * Bound to the tab so the feedback dialog never pairs one tab's drawing with another tab's file.
   */
  openedSourceFile?: CapturedSourceFile | null;
  /** Fingerprint of the bytes this tab was opened from, to recognise the same file opened again. */
  openedContentHash?: string;
  /**
   * A new drawing Desk2D made (Quick setup, + New, after closing the last tab) and nobody has saved yet. Its
   * `sourceFileName` is only the name its first save will get, so it is never "the same file" as one being opened.
   */
  newDrawing?: boolean;
  /**
   * Template source name (e.g. a `.dwt` / `.f2dt` filename or built-in template label) while this new drawing
   * has not been saved under its own name yet. First Save opens Save As… and never overwrites the template.
   */
  fromTemplate?: string;
  /** True once the user explicitly named this drawing via Rename Drawing or Save As. */
  userNamed?: boolean;
  /** When the file was opened and its modification date on disk: DWG Compare tells older from newer with them. */
  fileFacts?: { openedAtMs: number; fileModifiedMs?: number };
  undoStack: CadDocument[];
  redoStack: CadDocument[];
  undoGroupStarts: number[];
  undoMarks: number[];
  undoControl: UndoControlMode;
  undoAuto: boolean;
  selectedIds: Set<string>;
  beditSession: BeditTabSession | null;
  lastErased: EraseBuffer | null;
  compareOverlay: DwgCompareResult | null;
  /** Finished DWG Compare run shown in the non-blocking result panel (overlay = its filtered view). */
  compareSession?: CompareSession | null;
  lispCommands: Record<string, string>;
  lispEnv: Map<string, unknown>;
  dirty: boolean;
  /** Incremented ONLY on document edits (never on camera pan/zoom) so autosave debounce stays true. */
  editRevision: number;
  /** The drawing as it was when the tab was last clean; Undo/Redo clear `dirty` only when they return to it. */
  savedCopy?: SavedDrawingCopy | null;
}

/** Redo keeps as many steps as Undo may (memory-based, at least 80; see undoBudget.ts). */
function capRedoStack(redo: CadDocument[]): CadDocument[] {
  const keep = undoStepsToKeep(redo);
  return redo.length > keep ? redo.slice(-keep) : redo;
}
const MAX_OPEN_GROUP_UNDO_HISTORY = 10000;
interface PlacementView {
  camera?: CameraState;
}

const framedHistorySnapshots = new WeakMap<CadDocument, PlacementView>();

/** Tab file name (e.g. `Plan.dxf`) of each document handed to autosave, stored with it so Restore keeps it. */
const autosaveFileNameByDoc = new WeakMap<CadDocument, string>();
const rememberAutosaveFileName = (doc: CadDocument, sourceFileName: string | undefined): CadDocument => {
  if (sourceFileName) autosaveFileNameByDoc.set(doc, sourceFileName);
  return doc;
};
const autosaveFileNameOf = (doc: CadDocument): string | undefined => autosaveFileNameByDoc.get(doc);
/** True when a picked file name ends in a drawing extension (a bare name would lose the tab's format). */
const hasDrawingExtension = (name: string): boolean => /\.(dxf|dwg|f2d|json)$/i.test(name);
/** The recovery-copy name of one or more drawings, with each drawing's name and objects for the start card. */
const autosaveLabel = (docs: CadDocument[]): AutosaveLabel => ({
  name: docs.length === 1 ? docs[0].name : `${docs[0].name} (+${docs.length - 1})`,
  drawings: docs.map((d) => drawingInfo(d, autosaveFileNameOf(d))),
});
/** Serializes drawings for a recovery copy in time slices, in parts moved out of the JS heap (huge drawings). */
const prepareAutosaveBlob =
  (docs: CadDocument[]) =>
  (isStale: () => boolean): Promise<Blob | null> =>
    collectChunksToBlob(serializeAutosaveChunks(docs, autosaveFileNameOf), { isStale, maxChars: MAX_REOPENABLE_TEXT_CHARS });
/** Identifies each file import, so overlapping imports keep their own progress banner. */
let importSeq = 0;
const serializeAutosaveProject = (doc: CadDocument): string => serializeProject(doc, true, autosaveFileNameOf(doc));

/** The log line for a too-large save, keeping the engine's own wording for diagnostics. */
const saveTooLargeLogLine = (msg: string, err: unknown): string =>
  err instanceof RangeError ? `${msg} [${err.message}]` : msg;
/** Why a save did not write anything, in the UI language (the desktop size limit gets its own advice). */
const saveFailedMessage = (
  fileName: string,
  res: { error?: string; tooLargeBytes?: number },
  lang: AppLanguage,
): string => {
  if (res.tooLargeBytes !== undefined) {
    const mib = Math.ceil(res.tooLargeBytes / (1024 * 1024));
    if (/\.dxf$/i.test(fileName)) return trFmt("Could not save \"{v0}\". DXF files must be smaller than 2 GiB. Split the drawing. Nothing was changed.", { v0: fileName }, lang);
    const limit = Math.round(desktopSaveLimit(fileName) / (1024 * 1024));
    const isF2d = /\.f2d$/i.test(fileName);
    // tekstfejl-samlekort-2: in every UI language, not only Danish.
    return trFmt(isF2d
      ? 'Could not save "{v0}": the file would be {v1} MiB, more than the {v2} MiB the desktop app can save. Nothing was changed — save as DXF (usually smaller), or split the drawing.'
      : 'Could not save "{v0}": the file would be {v1} MiB, more than the {v2} MiB the desktop app can save. Nothing was changed — split the drawing.',
    { v0: fileName, v1: mib, v2: limit }, lang, 'tekstfejl');
  }
  // tekstfejl-samlekort-2 items 13 and 14: say what happened and what to do, in every UI language.
  if (res.error?.includes('original drawing is protected')) return trUi(ORIGINAL_PROTECTED, lang, 'tekstfejl');
  if (res.error?.includes('Choose a new file name')) return trUi('Existing drawings are protected, so none was overwritten. Choose a new name for the copy.', lang, 'tekstfejl');
  if (res.error?.includes('Could not secure')) return trUi('The backup copy could not be saved. Check the free space, or use Save As with a new name.', lang, 'tekstfejl');
  if (res.error?.includes('Save destination unavailable')) return trUi('The earlier file location is not available. Choose the file again with Save As.', lang, 'tekstfejl');
  if (res.error?.includes('changed outside Desk2D')) return trUi('The file was changed outside Desk2D, so it was not overwritten. Use Save As to save a separate copy.', lang, 'tekstfejl');
  return `Save error (${fileName}): ${res.error ?? 'Could not write file.'}`;
};
/**
 * Before saving a large drawing on the desktop, reclaim unreachable memory (e.g. the scene index of the
 * pre-edit snapshot) so writing the file has room; V8 may otherwise keep that garbage for minutes.
 */
const freeMemoryBeforeLargeSave = async (): Promise<void> => {
  if (isJsHeapNearLimit(0.5)) await relieveJsHeap(() => isJsHeapNearLimit(0.5), { maxWaitMs: 1500 });
};

const saveTooLargeMessage = (fileName: string, lang: AppLanguage): string =>
  trFmt("Could not save \"{v0}\": the drawing is too large to save in this format on this device. Nothing was changed. Close other open drawings (or restart Desk2D) and try again — or save in another format, or split the drawing.", { v0: fileName }, lang);

function historySnapshot(doc: CadDocument, placementView?: PlacementView, camera = doc.camera): CadDocument {
  if (!placementView) return doc;
  const snapshot = { ...doc, camera };
  framedHistorySnapshots.set(snapshot, placementView);
  return snapshot;
}

/** Shift mark/group stack indices when older undo entries are evicted from the front, and drop any indices outside `[0..maxLen]`. */
function shiftAndPruneUndoIndices(indices: readonly number[], droppedFromFront: number, maxLen: number): number[] {
  const out: number[] = [];
  for (const idx of indices) {
    const shifted = idx - droppedFromFront;
    if (shifted >= 0 && shifted <= maxLen) out.push(shifted);
  }
  return out;
}

/** Enforce undo history cap & shift/prune marks/groups (never evicting pre-group history while an UNDO BE group is open!). */
function capUndoStackState(
  stack: CadDocument[],
  control: UndoControlMode,
  groupStarts: readonly number[],
  marks: readonly number[],
): { undoStack: CadDocument[]; undoGroupStarts: number[]; undoMarks: number[] } {
  if (control === 'NONE') {
    return { undoStack: [], undoGroupStarts: [], undoMarks: [] };
  }
  if (groupStarts.length > 0) {
    const outerStart = groupStarts[0];
    const maxLen = Math.max(MAX_OPEN_GROUP_UNDO_HISTORY, outerStart + 2);
    if (stack.length <= maxLen) {
      return { undoStack: stack, undoGroupStarts: [...groupStarts], undoMarks: [...marks] };
    }
    const trimStart = outerStart + 1;
    const dropped = Math.min(stack.length - maxLen, Math.max(0, stack.length - trimStart - 1));
    if (dropped <= 0) {
      return { undoStack: stack, undoGroupStarts: [...groupStarts], undoMarks: [...marks] };
    }
    const nextStack = [...stack.slice(0, trimStart), ...stack.slice(trimStart + dropped)];
    const nextGroups = groupStarts.map((g, i) => (i > 0 && g > outerStart ? Math.max(trimStart, g - dropped) : g));
    const nextMarks: number[] = [];
    for (const m of marks) {
      if (m <= outerStart) nextMarks.push(m);
      else if (m >= trimStart + dropped) nextMarks.push(m - dropped);
    }
    return { undoStack: nextStack, undoGroupStarts: nextGroups, undoMarks: nextMarks };
  }
  // fortryd-graense: as many steps as fit in the memory budget, never fewer than 80 (undoBudget.ts).
  const maxLen = control === 'ONE' ? 1 : undoStepsToKeep(stack);
  const dropped = Math.max(0, stack.length - maxLen);
  const nextStack = dropped > 0 ? stack.slice(dropped) : stack;
  if (dropped > 0 && control !== 'ONE') markTrimmedUndoStack(nextStack);
  return {
    undoStack: nextStack,
    undoGroupStarts: shiftAndPruneUndoIndices(groupStarts, dropped, nextStack.length),
    undoMarks: shiftAndPruneUndoIndices(marks, dropped, nextStack.length),
  };
}

/** Push a document snapshot onto an undo stack while honoring `undoControl`, open UNDO groups, the memory-based cap (at least 80), and mark/group index alignment. */
function pushUndoToStack(
  stack: CadDocument[],
  snapshot: CadDocument,
  control: UndoControlMode,
  groupStarts: number[],
  marks: number[],
): { undoStack: CadDocument[]; undoGroupStarts: number[]; undoMarks: number[] } {
  if (control === 'NONE') {
    return { undoStack: stack, undoGroupStarts: [], undoMarks: [] };
  }
  return capUndoStackState([...stack, snapshot], control, groupStarts, marks);
}

const TRANSPARENT_COMMANDS = new Set([
  'ISOPLANE',
  'GRID',
  'SNAP',
  'ORTHO',
  'POLAR',
  'OSNAP',
  'OTRACK',
  'DYNMODE',
  'LWT',
  'CONSTRAINTINFER',
  'LAYER',
  '-LAYER',
  'PROPERTIES',
  'LINETYPE',
  'ZE',
  'ZA',
  'ZW',
  'ZOOM',
  'PAN',
  'CAL',
  'TEXTSCR',
  'GRAPHSCR',
]);

interface ClipboardPayload {
  entities: CadEntity[];
  blocks: Record<string, BlockDefinition>;
  layers: Layer[];
  textStyles: NonNullable<CadDocument['textStyles']>;
  dimStyles: NonNullable<CadDocument['dimStyles']>;
  cutFromBedit?: BeditTabSession['fields'];
  /** Units of the drawing the objects came from (kopi-enheder-01): Paste converts them to the target's units. */
  units?: ClipboardUnits;
  /** Linetype lengths of the drawing the objects came from (linjetype-skala-03). */
  linetypes?: ClipboardLinetypes;
  /** Internal parametric constraints, referenced parameters, and wire nets copied with the selection. */
  constraints?: ClipboardLinks['constraints'];
  wireNets?: ClipboardLinks['wireNets'];
  parameters?: ClipboardLinks['parameters'];
  /** Names and details of the copied objects' groups, so a paste keeps them (gruppe-navn-01). */
  groups?: CadDocument['groups'];
}

/** Name for a new blank tab in the user's language (Drawing1, Tegning1 …), skipping names already open. */
function untitledTabName(tabs: readonly DocTabState[], lang: AppLanguage): string {
  // A file can have been renamed outside Desk2D, independently of its document name.
  return nextUntitledDrawingName(tabs.flatMap(t => [t.doc.name, (t.sourceFileName ?? '').replace(/\.[^.]+$/, '')]), lang);
}

/** Startup-LISP load errors waiting to be shown once in the command log (see App effect). */
const pendingStartupLispErrors: string[] = [];

/** The opened file's modification date, kept beside (never inside) the feedback capture (DWG Compare order). */
const capturedFileModifiedMs = new WeakMap<CapturedSourceFile, number>();

/** What DWG Compare knows about a tab's file: name, date saved in it, its date on disk, when it was opened. */
function compareFileFacts(tab: DocTabState): CompareFileFacts {
  const fileName = tab.sourceFileName;
  const ext = fileName?.split('.').pop()?.toLowerCase();
  const opened = Boolean(tab.fileFacts);
  // A .f2d keeps its save time in the drawing; a DXF/DWG in $TDUPDATE. A drawing made here has none.
  const saved = opened ? Date.parse((ext === 'f2d' ? tab.doc.modifiedAt : tab.doc.sourceSavedAt) ?? '') : NaN;
  return {
    ...(fileName ? { fileName } : {}),
    ...(Number.isFinite(saved) ? { savedAtMs: saved } : {}),
    ...(tab.fileFacts?.fileModifiedMs !== undefined ? { fileModifiedMs: tab.fileFacts.fileModifiedMs } : {}),
    ...(tab.fileFacts ? { openedAtMs: tab.fileFacts.openedAtMs } : {}),
  };
}

/** Captures an opened file for the opt-in feedback attachment (bytes only up to MAX_CAPTURED_SOURCE_BYTES). */
async function captureOpenedSourceFile(file: File | DesktopDxf): Promise<CapturedSourceFile | null> {
  const captured = await captureOpenedSourceFileBytes(file);
  const modified = (file as { lastModified?: unknown }).lastModified;
  if (captured && typeof modified === 'number' && Number.isFinite(modified) && modified > 0) capturedFileModifiedMs.set(captured, modified);
  return captured;
}

async function captureOpenedSourceFileBytes(file: File | DesktopDxf): Promise<CapturedSourceFile | null> {
  if (/\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name)) return null;
  const base = {
    name: file.name,
    size: file.size,
    mimeType: ('type' in file && file.type) || 'application/octet-stream',
    capturedAt: new Date().toISOString(),
  };
  if (file.size <= MAX_CAPTURED_SOURCE_BYTES && 'arrayBuffer' in file) {
    return { ...base, bytes: new Uint8Array(await file.arrayBuffer()) };
  }
  return {
    ...base,
    bytes: null,
    truncatedReason: 'File exceeds 12 MB auto-capture limit (attach manually if needed)',
    unavailableReason: 'too-large',
  };
}

/** Relative folder path when the browser/drop supplies one, otherwise `file.name`. */
const filePathOf = (file: File): string => (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;

/**
 * Picture files chosen with drawings in one Open, drop or desktop open (billede-i-dxf-01, billednavn-dxf-01): by
 * `pictureFileKey`; path-qualified files when a folder path is visible; names chosen twice as different files;
 * conflicted names (multiple files OR multiple distinct paths in a drawing without a disambiguating path); and used keys.
 */
interface BatchPictures {
  files: Map<string, File>;
  filesByPath: Map<string, File>;
  ambiguous: Set<string>;
  conflicted: Set<string>;
  used: Set<string>;
  notices: string[];
}

/** Read a picture file as a data URL, inferring its image MIME type from its name when the OS/browser omits it. */
async function readPictureDataUrl(picture: File): Promise<string> {
  const mime = picture.type && /^image\//i.test(picture.type) ? picture.type : pictureMimeType(picture.name);
  const source: Blob = mime && picture.type !== mime ? new Blob([picture], { type: mime }) : picture;
  const dataUrl = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => resolve('');
    reader.readAsDataURL(source);
  });
  return /^data:image\//i.test(dataUrl) ? dataUrl : '';
}

/** Read every batch picture that one or more drawings link to and still miss; marks all linked batch files as taken. */
async function readBatchPicturesForDocs(
  docs: readonly CadDocument[],
  batch: BatchPictures | undefined,
): Promise<Array<{ name: string; fileName: string; dataUrl: string; targetLinkKey?: string }>> {
  if (!batch) return [];
  const pathKeysByBase = new Map<string, string[]>();
  for (const normPath of batch.filesByPath.keys()) {
    const baseKey = pictureFileKey(normPath);
    const list = pathKeysByBase.get(baseKey) ?? [];
    list.push(normPath);
    pathKeysByBase.set(baseKey, list);
  }
  const missingByKey = new Map<string, string>();
  for (const d of docs) {
    for (const key of linkedImageNames(d)) {
      if (batch.files.has(key) || batch.ambiguous.has(key) || pathKeysByBase.has(key)) batch.used.add(key);
    }
    for (const name of missingImageFiles(d)) {
      const key = pictureFileKey(name);
      if (!missingByKey.has(key)) missingByKey.set(key, name);
    }
  }
  const loaded: Array<{ name: string; fileName: string; dataUrl: string; targetLinkKey?: string }> = [];
  for (const [key] of missingByKey) {
    const pathCandidates = pathKeysByBase.get(key) ?? [];
    if (pathCandidates.length > 0) {
      const dataUrlCache = new Map<string, string>();
      const seenPairs = new Set<string>();
      let hadAmbiguous = false;
      for (const d of docs) {
        const res = matchBatchPicturesForDoc(d, key, pathCandidates);
        if (res.ambiguous) hadAmbiguous = true;
        for (const m of res.matched) {
          const pairKey = `${m.candidate}\u0000${m.linkKey}`;
          if (seenPairs.has(pairKey)) continue;
          seenPairs.add(pairKey);
          const picture = batch.filesByPath.get(m.candidate);
          if (!picture) continue;
          let dataUrl = dataUrlCache.get(m.candidate);
          if (dataUrl === undefined) {
            dataUrl = await readPictureDataUrl(picture);
            dataUrlCache.set(m.candidate, dataUrl);
          }
          if (dataUrl) loaded.push({ name: m.candidate, fileName: imageFileName(m.candidate), dataUrl, targetLinkKey: m.linkKey });
        }
      }
      if (hadAmbiguous) batch.conflicted.add(key);
      continue;
    }
    if (batch.ambiguous.has(key)) {
      batch.conflicted.add(key);
      continue;
    }
    const picture = batch.files.get(key);
    if (!picture) continue;
    const chosenPath = filePathOf(picture);
    const matches = docs.map((d) => matchLinkedImageTarget(d, chosenPath));
    if (matches.some((m) => m.kind === 'ambiguous')) batch.conflicted.add(key);
    if (!matches.some((m) => m.kind === 'path' || m.kind === 'basename')) continue;
    const dataUrl = await readPictureDataUrl(picture);
    if (dataUrl) loaded.push({ name: chosenPath, fileName: picture.name, dataUrl });
  }
  return loaded;
}

/** Show each picture file that came with the drawing in the images that link to it; marks those files as taken. */
async function fillFromBatchPictures(doc: CadDocument, batch: BatchPictures | undefined): Promise<CadDocument> {
  const loaded = await readBatchPicturesForDocs([doc], batch);
  for (const item of loaded) doc = fillLinkedImages(doc, item.name, item.dataUrl, item.targetLinkKey).doc;
  return doc;
}

/**
 * The bytes of the file a tab was opened from while the drawing has not changed since and keeps that file's
 * name: Save All copies them instead of writing the drawing again (skabelon-indgange-01).
 */
function unchangedOpenedBytes(t: DocTabState): Uint8Array | null {
  const f = t.openedSourceFile;
  if (!f?.bytes || f.relation === 'split-from' || t.dirty || t.beditSession || t.editRevision !== 0) return null;
  return f.name === t.sourceFileName ? f.bytes : null;
}

/** Why a ZIP of drawings did not open, in the user's language. Nothing in it was opened. */
function drawingZipRefusal(fileName: string, err: unknown, lang: AppLanguage): string {
  const problem = err instanceof DrawingZipError ? err.problem : 'corrupt';
  const limit = problem === 'unpacked-too-large' ? MAX_DRAWING_ZIP_UNPACKED_BYTES : MAX_DRAWING_ZIP_BYTES;
  const vars = { file: fileName, size: Math.round(limit / (1024 * 1024)), path: err instanceof DrawingZipError ? err.detail : '' };
  switch (problem) {
    case 'encrypted':
      return trFmt('Could not open "{file}": the ZIP file is password-protected. Unpack it with its password, then open the drawings. Nothing was opened.', vars, lang);
    case 'too-large':
      return trFmt('Could not open "{file}": the ZIP file is too large (over {size} MB). Unpack it and open the drawings one at a time. Nothing was opened.', vars, lang);
    case 'unpacked-too-large':
      return trFmt('Could not open "{file}": the drawings in the ZIP file take up more than {size} MB together once unpacked. Unpack it and open the drawings in smaller groups or one at a time. Nothing was opened.', vars, lang);
    case 'unsafe-path':
      return trFmt('Could not open "{file}": it contains a file path outside its folder ({path}). Nothing was opened.', vars, lang);
    case 'no-drawings':
      return trFmt('Could not open "{file}": it contains no drawings (.dwg, .dxf or .f2d). Nothing was opened.', vars, lang);
    default:
      return trFmt('Could not open "{file}": the ZIP file is damaged or incomplete. Nothing was opened.', vars, lang);
  }
}

function makeFreshTab(
  doc: CadDocument,
  sourceFileName?: string,
  openedSourceFile: CapturedSourceFile | null = null,
  saveOrigin?: SaveOrigin,
  openedContentHash?: string | null,
  tabId = createId('tab'),
): DocTabState {
  // LISP files the user chose to "load in every drawing" (definitions only; the drawing is never changed).
  // Preview group: only active while Scripts & Macros is enabled, so it can always be managed in the UI.
  const scriptingOn = isFeatureEnabled('automation_scripting', readShowPreviewFeatures());
  const startup = scriptingOn ? loadStartupLisp(doc) : { env: new Map<string, unknown>(), commands: {}, errors: [] as string[] };
  for (const e of startup.errors) if (!pendingStartupLispErrors.includes(e)) pendingStartupLispErrors.push(e);
  return {
    tabId,
    doc,
    sourceFileName,
    saveOrigin: saveOrigin ?? {},
    openedSourceFile,
    ...(openedContentHash ? { openedContentHash } : {}),
    ...(openedSourceFile && openedSourceFile.relation !== 'split-from' ? { fileFacts: {
      openedAtMs: Number.isFinite(Date.parse(openedSourceFile.capturedAt)) ? Date.parse(openedSourceFile.capturedAt) : Date.now(),
      ...(capturedFileModifiedMs.has(openedSourceFile) ? { fileModifiedMs: capturedFileModifiedMs.get(openedSourceFile) } : {}),
    } } : {}),
    undoStack: [],
    redoStack: [],
    undoGroupStarts: [],
    undoMarks: [],
    undoControl: 'ALL',
    undoAuto: true,
    selectedIds: new Set(),
    beditSession: null,
    lastErased: null,
    compareOverlay: null,
    lispCommands: startup.commands,
    lispEnv: startup.env,
    dirty: false,
    editRevision: 0,
  };
}

/** A tab for a new drawing (see `newDrawing`): an opened file may take its place while nobody has worked in it. */
function makeNewDrawingTab(doc: CadDocument, fileName?: string, tabId?: string): DocTabState {
  return { ...makeFreshTab(doc, fileName, null, undefined, undefined, tabId), newDrawing: true };
}

function makeStartupTab(prefs: StartupPreferences, format: DefaultDrawingFormat): DocTabState {
  const { doc, example } = createStartupDocument(prefs.drawing, prefs.units, untitledDrawingBase(prefs.language) + '1');
  // Quick setup can replace the original tab id. An untouched example must still give way to Open.
  if (example) return { ...makeNewDrawingTab(doc), example };
  const fromTemplate = prefs.drawing === 'floorplan-empty-mm' || prefs.drawing === 'workshop-part-mm'
    ? getDrawingTemplate(prefs.drawing).label : undefined;
  return { ...makeNewDrawingTab(doc, formatDrawingFileName(doc.name, format)), example, fromTemplate };
}

/**
 * Opening a file named like a new drawing (Drawing1.f2d opened while the unsaved Drawing1 has work in it): the new
 * drawing takes the next free name, as "+ New" would have named it after the file, so the two tabs can be told apart
 * and its first save never goes to the opened file's name. A name the user gave it is kept.
 */
function renameNewDrawingsNamedLike(tabs: DocTabState[], opened: DocTabState, lang: AppLanguage): { tabs: DocTabState[]; renamed: [string, string][] } {
  const name = opened.sourceFileName?.trim().toLowerCase();
  const renamed: [string, string][] = [];
  if (!name) return { tabs, renamed };
  let out = tabs;
  for (let i = 0; i < out.length; i++) {
    const t = out[i];
    const own = t.sourceFileName ?? '';
    if (t === opened || !t.newDrawing || own.trim().toLowerCase() !== name || !isUntitledDrawingName(t.doc.name)) continue;
    const base = untitledTabName(out, lang);
    const fileName = base + (/\.[^.]+$/.exec(own)?.[0] ?? '');
    const next: DocTabState = {
      ...t,
      doc: { ...t.doc, name: base },
      sourceFileName: fileName,
      beditSession: t.beditSession ? { ...t.beditSession, savedDoc: { ...t.beditSession.savedDoc, name: base } } : t.beditSession,
      // Unsaved work: the recovery copy takes the new name with it.
      ...(t.dirty || t.beditSession?.dirty ? { editRevision: t.editRevision + 1 } : {}),
    };
    renamed.push([own, fileName]);
    out = out.map((x, j) => (j === i ? next : x));
  }
  return { tabs: out, renamed };
}

/** A confirmed Save As (including a name chosen in the system picker) also claims a file name. */
function resolveSavedTabNames(tabs: DocTabState[], saved: ReadonlyMap<string, DrawingSave>, lang: AppLanguage) {
  if (!tabs.some(t => t.newDrawing)) return tabs;
  for (const tab of tabs) {
    const receipt = saved.get(tab.tabId);
    if (!tab.newDrawing && receipt && receipt.snapshot.sourceFileName !== tab.sourceFileName) {
      tabs = renameNewDrawingsNamedLike(tabs, tab, lang).tabs;
    }
  }
  return tabs;
}

function isCadDoc(v: unknown): v is CadDocument {
  return Boolean(
    v &&
      typeof v === 'object' &&
      Array.isArray((v as CadDocument).entities) &&
      Array.isArray((v as CadDocument).layers),
  );
}

/** Refresh source-linked parts lists and table formulas in the same undo step as the edit. */
function syncDocumentTables(source: CadDocument, refreshUnitFormulasOnly = false): CadDocument {
  const doc = refreshGroupedPartsLists(source);
  const evalOpts = { decimalSeparator: doc.dimStyle?.decimalSeparator, refreshUnitFormulasOnly };
  const syncList = (list: CadEntity[]): { list: CadEntity[]; changed: boolean } => {
    let changed = false;
    const next = list.map((e) => {
      if (e.type !== 'table') return e;
      const hasFormula =
        (e.formulas && Object.keys(e.formulas).length > 0) ||
        (!refreshUnitFormulasOnly && e.cells.some((row) => row.some((cell) => cell.trim().startsWith('='))));
      if (!hasFormula) return e;
      const evaled = evaluateTableFormulas(e, evalOpts);
      if (evaled !== e) changed = true;
      return evaled;
    });
    return { list: changed ? next : list, changed };
  };

  const modelRes = syncList(doc.entities);
  let layoutsChanged = false;
  const nextLayouts = doc.layouts.map((l) => {
    if (!l.paperEntities?.length) return l;
    const res = syncList(l.paperEntities);
    if (!res.changed) return l;
    layoutsChanged = true;
    return { ...l, paperEntities: res.list };
  });
  let blocksChanged = false;
  let nextBlocks = doc.blocks;
  for (const [k, blk] of Object.entries(doc.blocks)) {
    const res = syncList(blk.entities);
    if (res.changed) {
      if (!blocksChanged) nextBlocks = { ...doc.blocks };
      blocksChanged = true;
      nextBlocks[k] = { ...blk, entities: res.list };
    }
  }
  if (!modelRes.changed && !layoutsChanged && !blocksChanged) return doc;
  return {
    ...doc,
    entities: modelRes.list,
    layouts: layoutsChanged ? nextLayouts : doc.layouts,
    blocks: blocksChanged ? nextBlocks : doc.blocks,
  };
}

/**
 * Dock header (pin / swap side) for a side panel. Built outside App on purpose: the element is memoized, and
 * handlers created inside App would keep the App render they came from alive — and with it every drawing open at
 * that moment, long after those drawings are closed (the memo is rebuilt only when the panel layout changes).
 */
function buildDockHeaderControls(
  id: SidePanelId,
  side: 'left' | 'right',
  pinned: boolean,
  uiLang: AppLanguage,
  togglePin: (id: SidePanelId) => void,
  swapSide: (id: SidePanelId) => void,
) {
  return (
    <DockHeaderControls
      id={id}
      side={side}
      pinned={pinned}
      uiLang={uiLang}
      onTogglePin={() => togglePin(id)}
      onSwapSide={() => swapSide(id)}
    />
  );
}

/**
 * Clears a notice after `ms`; returns the effect cleanup. Kept outside App so neither the timer nor the cleanup
 * holds the App render that showed the notice (and every drawing open then): a "too large to open" notice used to
 * keep the closed drawings alive for its 7 seconds, so re-opening right after closing them was refused again.
 */
function clearNoticeAfter(el: HTMLElement, setNotice: (next: null) => void, ms: number): () => void {
  let timer: number | undefined;
  let pressed: number | undefined;
  const pause = () => window.clearTimeout(timer);
  const resume = () => {
    pause();
    if (pressed === undefined && !el.matches(':hover, :focus-within')) {
      timer = window.setTimeout(() => setNotice(null), ms);
    }
  };
  // A press can end outside the notice. Keep the target alive until release.
  const events = new AbortController();
  const options = { signal: events.signal, capture: true };
  el.addEventListener('pointerenter', pause, options);
  el.addEventListener('pointerleave', resume, options);
  el.addEventListener('focusin', pause, options);
  el.addEventListener('focusout', resume, options);
  el.addEventListener('pointerdown', e => { pressed = e.pointerId; pause(); }, options);
  const release = (e: PointerEvent) => {
    if (pressed !== e.pointerId) return;
    pressed = undefined;
    resume();
  };
  window.addEventListener('pointerup', release, options);
  window.addEventListener('pointercancel', release, options);
  resume();
  return () => { pause(); events.abort(); };
}

/** Isolate canvas rendering errors so open tabs, autosave, and Save/Export controls stay alive. */
class CanvasErrorBoundary extends React.Component<
  { resetKey: string; children: React.ReactNode },
  { error: Error | null; prevResetKey: string }
> {
  constructor(props: { resetKey: string; children: React.ReactNode }) {
    super(props);
    this.state = { error: null, prevResetKey: props.resetKey };
  }

  static getDerivedStateFromError(error: Error): Partial<{ error: Error | null }> {
    return { error };
  }

  static getDerivedStateFromProps(
    props: { resetKey: string },
    state: { error: Error | null; prevResetKey: string },
  ) {
    if (props.resetKey !== state.prevResetKey) {
      return { error: null, prevResetKey: props.resetKey };
    }
    return null;
  }

  render() {
    if (this.state.error) {
      return (
        <div
          className="cad-canvas-wrap"
          role="alert"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 10,
            padding: 24,
            background: '#111827',
            color: '#e5e7eb',
            textAlign: 'center',
          }}
        >
          <strong style={{ fontSize: 14 }}>{trUi("Canvas Render Recovery", readAppLanguage())}</strong>
          <p style={{ margin: 0, maxWidth: 480, fontSize: 12, color: '#9ca3af' }}>
            {trUi("The viewport hit an unexpected drawing error (", readAppLanguage())}{this.state.error.message}{trUi("). Your open tabs and unsaved work are still intact—you can Save/Export or reload the viewport.", readAppLanguage())}
          </p>
          <button
            type="button"
            className="mini-btn accent"
            onClick={() => this.setState({ error: null })}
          >
            {trUi("Reload Viewport", readAppLanguage())}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

/** Non-serialized Symbol metadata attached to CadDocument snapshots so Ctrl+Z/Ctrl+Y accurately syncs AI history, units, and layer view-flags without altering .f2d JSON. */
const AGENT_COMMITS_SYM = Symbol('free2dcadAgentCommits');
const AGENT_COMMIT_META_SYM = Symbol('free2dcadAgentCommitMeta');

interface AgentCommitMeta {
  turn?: object;
  revision?: number;
  changedUnits: boolean;
  changedLayerViewFlags: boolean;
}

type TrackedCadDocument = CadDocument & {
  [AGENT_COMMITS_SYM]?: readonly string[];
  [AGENT_COMMIT_META_SYM]?: AgentCommitMeta;
};

function getActiveAgentCommitIds(d: CadDocument): readonly string[] {
  return (d as TrackedCadDocument)[AGENT_COMMITS_SYM] ?? [];
}

function getAgentCommitMeta(d: CadDocument): AgentCommitMeta | undefined {
  return (d as TrackedCadDocument)[AGENT_COMMIT_META_SYM];
}

function layersViewFlagsDiffer(prevLayers: readonly Layer[], nextLayers: readonly Layer[]): boolean {
  const prevByName = new Map(prevLayers.map((l) => [l.name.toLowerCase(), l]));
  for (const nl of nextLayers) {
    const pl = prevByName.get(nl.name.toLowerCase());
    if (pl && (pl.visible !== nl.visible || pl.frozen !== nl.frozen)) {
      return true;
    }
  }
  return false;
}

/** Source-unit declarations and drawing-data settings (`dimLayer`) belong to the drawing even when Undo preserves current drafting settings. */
function restoreSourceUnitDeclaration(settings: DrawingSettings, historical: DrawingSettings): DrawingSettings {
  const { unsupportedSourceUnits, unsupportedSourceUnitsCode, importUnitsNote, dimLayer } = historical;
  if (
    settings.unsupportedSourceUnits === unsupportedSourceUnits &&
    settings.unsupportedSourceUnitsCode === unsupportedSourceUnitsCode &&
    settings.importUnitsNote === importUnitsNote &&
    settings.dimLayer === dimLayer
  ) return settings;
  const next: DrawingSettings = { ...settings, unsupportedSourceUnits, unsupportedSourceUnitsCode, importUnitsNote };
  if (dimLayer === undefined) delete next.dimLayer;
  else next.dimLayer = dimLayer;
  return next;
}

function undoLabelFromLog(logMsg: string | undefined, fallback: string): string {
  const m = logMsg ? /^([A-Z][A-Z0-9_-]*):/.exec(logMsg.trim()) : null;
  return (m && resolveCommandUndoLabel(m[1])) || fallback;
}

function defaultToolPanelUndoLabel(panelId: ToolPanelId | undefined): string | undefined {
  switch (panelId) {
    case 'preflight': return 'Pre-Export Check';
    case 'count': return 'Count';
    case 'find': return 'Find & Replace';
    case 'purge': return 'Purge';
    case 'array': return 'Array';
    case 'trace': return 'Review Trace';
    case 'styles': return 'Text Styles';
    case 'spell': return 'Spell Check';
    default: return undefined;
  }
}

function defaultDialogUndoLabel(dlg: ActiveDialog, dlgTab?: string): string | undefined {
  switch (dlg) {
    case 'plot': return 'Plot / PDF';
    case 'layouts': return 'Layout Manager';
    case 'parameters': return 'Parameters Manager';
    case 'constraints': return 'Constraints';
    case 'aliases': return 'Custom Aliases';
    case 'dataLink': return 'CSV / Excel Data Link';
    case 'wireReport': return 'Electrical Wire Report';
    case 'workingDrawing': return 'Working Drawing';
    case 'superhatch': return 'SuperHatch';
    case 'attributes': return 'Edit Attribute Values';
    case 'xref': return 'Xref Manager';
    case 'bedit': return 'Block Editor';
    case 'block': return 'Create Block';
    case 'insert': return 'Insert Block';
    case 'mtext': return 'Multiline Text';
    case 'table': return 'Table';
    case 'hatch': return 'Hatch';
    case 'units': return 'Units & Styles';
    case 'count': return 'Count';
    case 'extract': return 'Parts List (BOM)';
    case 'trace': return 'Review Trace';
    case 'spell': return 'Spell Check';
    case 'field': return 'Dynamic Field';
    case 'preflight': return 'Pre-Export Check';
    case 'fingerBox': return 'Finger-Joint Box';
    case 'styles': {
      switch (dlgTab) {
        case 'sectionStyles': return 'Section & Graphic Styles';
        case 'dimStyles': return 'Dimension Styles';
        case 'layerStates': return 'Layer States';
        case 'plotStyles': return 'CTB / STB Plot Styles';
        default: return 'Text Styles';
      }
    }
    default: return undefined;
  }
}

// A scale adjustment changes the next text suggestion in the same history step.
// Granular undo should still preserve unrelated preferences and the current view.
function annotationSettingsAfterHistoryStep(current: CadDocument, step: CadDocument): DrawingSettings {
  const settings = pointStyleAfterHistoryStep(current, step, current.settings);
  if (settings.textHeight === step.settings.textHeight) return settings;
  const changedSizes = current.dimStyle.scale !== step.dimStyle.scale ||
    current.dimStyle.textHeight !== step.dimStyle.textHeight ||
    (current.entities !== step.entities && current.entities.length === step.entities.length &&
      current.entities.some((e, i) => e.standardHeight !== undefined && e.id === step.entities[i].id &&
        e.standardHeight !== step.entities[i].standardHeight));
  return changedSizes ? { ...settings, textHeight: step.settings.textHeight } : settings;
}

/**
 * Shared Undo transition enforcing BEDIT isolation, active TRACE base protection, and view-only layer flag preservation.
 * `label` is the undone step's name for the history line; it moves with the step to the redo stack.
 */
function applyUndoOnTab(tab: DocTabState): {
  tab: DocTabState;
  outcome: 'ok' | 'empty' | 'blocked_trace';
  label?: string;
  undoneSnapshot?: CadDocument;
  redoSnapshot?: CadDocument;
} {
  // Inside BEDIT: undo ONLY inside the block editor stack (never revert back into main model!)
  if (tab.beditSession) {
    if (tab.beditSession.undoStack.length === 0) return { tab, outcome: 'empty' };
    const previous = tab.beditSession.undoStack[tab.beditSession.undoStack.length - 1];
    const redoSnapshot = tab.doc;
    const label = moveUndoNameToRedo(previous, redoSnapshot);
    return {
      outcome: 'ok',
      label,
      undoneSnapshot: previous,
      redoSnapshot,
      tab: {
        ...tab,
        doc: {
          ...previous,
          camera: tab.doc.camera,
          settings: restoreSourceUnitDeclaration(tab.doc.settings, previous.settings),
          activeSpace: tab.doc.activeSpace,
          tiledVports: tab.doc.tiledVports,
        },
        beditSession: {
          ...tab.beditSession,
          undoStack: tab.beditSession.undoStack.slice(0, -1),
          redoStack: [...tab.beditSession.redoStack, redoSnapshot],
          undoGroupStarts: shiftAndPruneUndoIndices(tab.beditSession.undoGroupStarts, 0, tab.beditSession.undoStack.length - 1),
          undoMarks: shiftAndPruneUndoIndices(tab.beditSession.undoMarks, 0, tab.beditSession.undoStack.length - 1),
          dirty: true,
        },
        selectedIds: new Set(),
        editRevision: tab.editRevision + 1,
      },
    };
  }

  if (tab.undoStack.length === 0) return { tab, outcome: 'empty' };
  const previous = tab.undoStack[tab.undoStack.length - 1];
  // Protect base model geometry, structural layers, blocks AND active Trace boundary from UNDO while a review TRACE is active!
  if (tab.doc.activeTraceId) {
    const altersBaseOrExitsTrace =
      previous.entities !== tab.doc.entities ||
      !layersStructurallyEqual(previous.layers, tab.doc.layers) ||
      previous.blocks !== tab.doc.blocks ||
      !(previous.traces?.some((t) => t.id === tab.doc.activeTraceId));
    if (altersBaseOrExitsTrace) {
      return { tab, outcome: 'blocked_trace' };
    }
  }
  const curCommitMeta = getAgentCommitMeta(tab.doc);
  const preserveViewFlags =
    curCommitMeta?.changedLayerViewFlags === true
      ? false
      : Boolean(tab.doc.activeTraceId) ||
        (layersStructurallyEqual(previous.layers, tab.doc.layers) &&
          (previous.entities !== tab.doc.entities ||
            previous.traces !== tab.doc.traces ||
            previous.blocks !== tab.doc.blocks ||
            previous.layouts !== tab.doc.layouts ||
            previous.constraints !== tab.doc.constraints));
  const nextActiveSpace =
    tab.doc.activeSpace === 'model' || previous.layouts.some((l) => l.id === tab.doc.activeSpace)
      ? tab.doc.activeSpace
      : previous.activeSpace === 'model' || previous.layouts.some((l) => l.id === previous.activeSpace)
        ? previous.activeSpace
        : 'model';
  const granular = tab.doc.settings.granularUndo ?? true;
  const placementView = framedHistorySnapshots.get(previous);
  const unitsChanged = curCommitMeta?.changedUnits === true || previous.settings.units !== tab.doc.settings.units;
  const nextSettings = !granular
    ? previous.settings
    : unitsChanged
      ? {
          ...tab.doc.settings,
          units: previous.settings.units,
          linetypePatterns: previous.settings.linetypePatterns,
          linetypeDefinitions: previous.settings.linetypeDefinitions,
          precision: previous.settings.precision,
          gridSpacing: previous.settings.gridSpacing,
          snapSpacing: previous.settings.snapSpacing,
          textHeight: previous.settings.textHeight,
          filletRadius: previous.settings.filletRadius,
          chamferDist1: previous.settings.chamferDist1,
          chamferDist2: previous.settings.chamferDist2,
          offsetDist: previous.settings.offsetDist,
          mlineWidth: previous.settings.mlineWidth,
          donutInner: previous.settings.donutInner,
          donutOuter: previous.settings.donutOuter,
          pdsize: previous.settings.pdsize,
          hatchScale: previous.settings.hatchScale,
          hatchGapTolerance: previous.settings.hatchGapTolerance,
          dimDefaultOffset: previous.settings.dimDefaultOffset,
        }
      : annotationSettingsAfterHistoryStep(tab.doc, previous);
  const redoSnapshot = historySnapshot(tab.doc, placementView, placementView?.camera);
  const label = moveUndoNameToRedo(previous, redoSnapshot);
  const isolationChanged = previous.layerIsolation !== tab.doc.layerIsolation;
  const currentLayerStep =
    previous.currentLayer !== tab.doc.currentLayer &&
    previous.entities === tab.doc.entities &&
    previous.blocks === tab.doc.blocks &&
    previous.layouts === tab.doc.layouts &&
    previous.constraints === tab.doc.constraints;
  // Always preserve the user's CURRENT activeTraceId (including null!) and view-only layer visibility flags (except when undoing an explicit AI layer-flag edit)!
  const undone: DocTabState = {
      ...tab,
      doc: {
        ...previous,
        // Undo keeps the layer the user draws on, unless the undone step removed the layer that was current when it
        // began (deleting the current layer): then that layer comes back as current (nyt-lag-aktuelt-01).
        currentLayer:
          granular && !isolationChanged && !currentLayerStep && previous.layers.some((l) => l.name === tab.doc.currentLayer) &&
          tab.doc.layers.some((l) => l.name === previous.currentLayer)
            ? tab.doc.currentLayer
            : previous.currentLayer,
        layers: preserveViewFlags ? preserveViewLayerFlags(previous.layers, tab.doc.layers) : previous.layers,
        activeTraceId: tab.doc.activeTraceId ?? null,
        // The camera centre and zoom belong to the coordinate units of the snapshot.
        camera: granular && !placementView && !unitsChanged ? tab.doc.camera : previous.camera,
        settings: restoreSourceUnitDeclaration(nextSettings, previous.settings),
        activeSpace: nextActiveSpace,
        tiledVports: tab.doc.tiledVports,
      },
      undoStack: tab.undoStack.slice(0, -1),
      redoStack: [...tab.redoStack, redoSnapshot],
      undoGroupStarts: shiftAndPruneUndoIndices(tab.undoGroupStarts, 0, tab.undoStack.length - 1),
      undoMarks: shiftAndPruneUndoIndices(tab.undoMarks, 0, tab.undoStack.length - 1),
      selectedIds: new Set(),
      dirty: true,
      editRevision: tab.editRevision + 1,
  };
  // Back at the content of the tab's file: nothing is unsaved any more.
  return {
    outcome: 'ok',
    tab: matchesSavedCopy(undone) ? { ...undone, dirty: false } : undone,
    label,
    undoneSnapshot: previous,
    redoSnapshot,
  };
}

function fitCameraForDoc(targetDoc: CadDocument, w: number, h: number): CameraState {
  const bb = documentBBox(targetDoc);
  if (!isBBoxValid(bb)) return { x: 0, y: 0, zoom: 2 };
  return extentsCamera(bb, w, h);
}

const sameCamera = (a: CameraState, b: CameraState) => a.x === b.x && a.y === b.y && a.zoom === b.zoom;
/** Camera changes closer together than this are one gesture (wheel notches, a pan): ZOOM P skips them as one step. */
const VIEW_GESTURE_MS = 700;
const VIEW_HISTORY_MAX = 30;

export const App: React.FC = () => {
  const [defaults, setDefaults] = useState(readStartupPreferences);
  const [welcome, setWelcome] = useState<{draft: StartupPreferences; manual: boolean} | null>(
    () => defaults.hideWelcome ? null : {draft: defaults, manual: false},
  );
  const setup = welcome?.draft;
  // seneste-filer-web: Quick setup was answered in an earlier session, so this start is day 2 or later (Welcome back).
  // The desktop app keeps its start as before.
  const [returningStart] = useState(() => defaults.configured && !getTauriInvoke());
  const [startupReady, setStartupReady] = useState(() => !getTauriInvoke() && !('launchQueue' in window));
  const [defaultDrawingFormat, setDefaultDrawingFormat] = useState<DefaultDrawingFormat>(() => readDefaultDrawingFormat());
  const [tabs, setTabsState] = useState<DocTabState[]>(() => withSavedCopies([makeStartupTab(defaults, defaultDrawingFormat)]));
  // Every change of the tab list passes here, so each clean tab always carries its saved copy (see savedDrawing.ts).
  const setTabs = useCallback<React.Dispatch<React.SetStateAction<DocTabState[]>>>(
    (update) => setTabsState((prev) => withSavedCopies(typeof update === 'function' ? update(prev) : update)),
    [],
  );
  const initialTabId = useRef(tabs[0].tabId).current;
  const startupFile = useRef(false);
  // A file dropped or opened from the OS skips Quick setup (and the default-app prompt) on its way in.
  const markDirectFile = useCallback(() => {
    startupFile.current = true;
    setWelcome(null);
  }, []);
  // One rule for Open, drop and OS launch: the untouched start drawing gives way to the first file (bank-f-035).
  const importTabs = useCallback((prev: DocTabState[], tab: DocTabState) => {
    const next = placeOpenedTab(prev, tab, initialTabId);
    return next.length === 1 ? next : enforceCapturedSourceBudget(next, prev.length);
  }, [initialTabId]);
  useEffect(() => {
    if (startupReady) return;
    // Allow native file activation to arrive first, without interrupting an early command.
    const started = (e: Event) => {
      if (e instanceof KeyboardEvent && (e.key === 'Tab' || e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta')) {
        return;
      }
      setWelcome(cur => cur?.manual ? cur : null);
    };
    const timer = window.setTimeout(() => setStartupReady(true), 350);
    window.addEventListener('keydown', started, true);
    window.addEventListener('pointerdown', started, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', started, true);
      window.removeEventListener('pointerdown', started, true);
    };
  }, [startupReady]);
  // Mark panel buttons focused by a mouse click, so their keys go to the command line (see the key handler).
  useEffect(() => installMouseFocusMarker(document), []);
  // A file whose import threw has no tab; keep it so the feedback dialog can still offer it (opt-in).
  const [failedOpenFile, setFailedOpenFile] = useState<CapturedSourceFile | null>(null);
  const [drawingFailures, setDrawingFailures] = useState<ReturnType<typeof drawingFailure>[]>([]);
  // The notice outlives later successful opens (F-040), so its error report keeps the damaged file it is about.
  const drawingFailureSources = useRef(new Map<string, CapturedSourceFile | null>());
  useEffect(() => {
    if (drawingFailures.length === 0) drawingFailureSources.current.clear();
  }, [drawingFailures]);
  // Files of a type Desk2D cannot open: a plain explanation, never an error report (#252).
  const [refusedFiles, setRefusedFiles] = useState<UnsupportedOpen[]>([]);
  // A ZIP without drawings has its own notice only when no other problem needs the file card.
  const unsupportedOpens = drawingFailures.length || refusedFiles.some(f => !f.noDrawingsNotice) ? refusedFiles : [];
  // The file card shows the files from the latest open (bank-f-047 S2). A new open by the user closes the earlier
  // card and says so on the command line, so no line disappears unannounced (S1, N3). Kept in a ref because the
  // OS launch and drop handlers are registered once.
  const openProblemsRef = useRef<string[]>([]);
  openProblemsRef.current = [...drawingFailures, ...unsupportedOpens].map(f => f.name);
  const startNewOpenRef = useRef<() => void>(() => {});
  const [openBatch, setOpenBatch] = useState(0);
  const fileCardShown = drawingFailures.length + unsupportedOpens.length > 0;
  const [activeTabIdx, setActiveTabIdx] = useState(0);
  const [activeCommand, setActiveCommand] = useState<ActiveCommandState | null>(null);
  const activeCommandRef = useRef<ActiveCommandState | null>(null);
  activeCommandRef.current = activeCommand;
  const [suspendedStack, setSuspendedStack] = useState<ActiveCommandState[]>([]);
  const pendingWorkflowDoneRef = useRef<{ cmdName: string; workflowId: UsageWorkflowId } | null>(null);
  // Tracks snapshots pushed during an active multi-copy COPY session so mid-command U/Ctrl+Z undoes one copy,
  // while ending COPY collapses all placed copies into a single named undo step (fortryd-navne-01).
  const copyUndoSessionRef = useRef<{
    tabId: string;
    bedit: boolean;
    snapshots: CadDocument[];
    redoSnapshots: CadDocument[];
  } | null>(null);
  const finalizeCopyUndoSession = useCallback(() => {
    const sess = copyUndoSessionRef.current;
    if (!sess) return;
    copyUndoSessionRef.current = null;
    setTabs((prev) =>
      prev.map((tab) => {
        if (tab.tabId !== sess.tabId || sess.snapshots.length === 0) return tab;
        if (sess.bedit && tab.beditSession) {
          const res = collapseUndoSessionSnapshots(
            tab.beditSession.undoStack,
            sess.snapshots,
            tab.beditSession.undoGroupStarts,
            tab.beditSession.undoMarks,
            formatCopyUndoLabel,
          );
          if (res.collapsedCount <= 1) return tab;
          return {
            ...tab,
            beditSession: {
              ...tab.beditSession,
              undoStack: res.undoStack,
              undoGroupStarts: res.undoGroupStarts,
              undoMarks: res.undoMarks,
            },
          };
        }
        if (!sess.bedit && !tab.beditSession) {
          const res = collapseUndoSessionSnapshots(
            tab.undoStack,
            sess.snapshots,
            tab.undoGroupStarts,
            tab.undoMarks,
            formatCopyUndoLabel,
          );
          if (res.collapsedCount <= 1) return tab;
          return {
            ...tab,
            undoStack: res.undoStack,
            undoGroupStarts: res.undoGroupStarts,
            undoMarks: res.undoMarks,
          };
        }
        return tab;
      }),
    );
  }, [setTabs]);
  useLayoutEffect(() => {
    if (activeCommand?.name !== 'COPY' && copyUndoSessionRef.current) {
      finalizeCopyUndoSession();
    }
  }, [activeCommand?.name, activeTabIdx, finalizeCopyUndoSession]);
  const clearAllCommands = useCallback(() => {
    finalizeCopyUndoSession();
    pendingWorkflowDoneRef.current = null;
    spaceWholeRef.current = null;
    setActiveCommand(null);
    setSuspendedStack([]);
  }, [finalizeCopyUndoSession]);
  const prevSelectionByTabRef = useRef<Map<string, Set<string>>>(new Map());
  const [lastCommandName, setLastCommandName] = useState<string>('LINE');
  const [logSource] = useState(() => {
    // Allocate once per occurrence, outside React's replayable state updates.
    let serial = 0;
    const group = (lines: string[]) => lines.map(raw => ({ id: ++serial, raw }));
    const initial = group(ENABLE_AI && readShowPreviewFeatures()
      ? [
          `Desk2D v${APP_VERSION} — Strictly 2D CAD Studio: Native DWG/DXF/PDF/Illustrator Import, Parametric Constraints, CAD LISP/.SCR, Dynamic Blocks, XREFs, Multi-Viewport Publish, AI/Voice Assistant & 155+ Commands.`,
          'Drop .DWG / .DXF / .PDF / .AI / .SVG / .F2D / .DWT / Images, type any CAD command or (LISP), open AI Chat (AICHAT), or press F1 for searchable Help.',
        ]
      : [
          `Desk2D v${APP_VERSION} — Strictly 2D CAD Studio: Native DWG/DXF/SVG/AI/Vector-PDF, Layers, Blocks, Dimensions & Precision 2D Drafting.`,
          'Drop .DWG / .DXF / .PDF / .AI / .SVG / .F2D / .DWT / Images, type any CAD command, press F1 for Help, or open Settings (OPTIONS) to toggle Preview Features.',
        ]);
    return { initial, group };
  });
  const [history, setHistory] = useState(() => ({ entries: logSource.initial, follow: 0 }));
  const entries = history.entries;
  const logReset = history.follow;
  const logs = useMemo(() => entries.map(entry => entry.raw), [entries]);
  const logIds = useMemo(() => entries.map(entry => entry.id), [entries]);
  const [cliHistoryExpanded, setCliHistoryExpanded] = useState(false);
  const theme = setup?.theme ?? defaults.theme;
  const [showPreviewFeatures, setShowPreviewFeatures] = useState<boolean>(() => readShowPreviewFeatures());
  const [hiddenRibbonTabs, setHiddenRibbonTabs] = useState<RibbonTabId[]>(() => readHiddenRibbonTabs());
  const [commandLearningHints, setCommandLearningHints] = useState<boolean>(() => readCommandLearningHints());
  // "Comma on the command line" (#252): null until the user has chosen; x,y applies meanwhile.
  const [commandComma, setCommandComma] = useState<TypedCommaMode | null>(() => readCommandCommaMode());
  const [commaQuestion, setCommaQuestion] = useState<{
    raw: string;
    acceptsPoint: boolean;
    meta?: CommandPointMeta;
    fromCursorField: boolean;
    onChosen?: (mode: TypedCommaMode) => void;
  } | null>(null);
  // broek-indtastning-01: a whole number just ended with Space ("6" of "6 3/4"), so a fraction typed next is not
  // used as a second point.
  // An angle step suggests 45+1/2, because 45-1/2 there is 44.5 (vinkel-broek-og-valg-01).
  const spaceWholeRef = useRef<{ text: string; command: string; angle: boolean; tabId: string } | null>(null);
  // Academy Mode (off by default): the short guide video for the command just started.
  const [academyMode, setAcademyMode] = useState<boolean>(() => readAcademyMode());
  const academyActive = isAcademyModeActive(showPreviewFeatures, academyMode);
  const academyActiveRef = useRef(academyActive);
  academyActiveRef.current = academyActive;
  // The docked Academy column: null = closed (Academy Mode off); cmd null = no command yet; film null = no guide.
  const [academyPanel, setAcademyPanel] = useState<{ cmd: string | null; film: HelpVideoTutorial | null } | null>(null);
  // F-061: how the panel shows itself (pop out by itself, always, manually) and the width the user chose.
  const [academyView, setAcademyView] = useState<AcademyView>(() => readAcademyView());
  const academyViewRef = useRef(academyView);
  academyViewRef.current = academyView;
  const [academyCollapsed, setAcademyCollapsed] = useState<boolean>(() =>
    academyCollapsedAtStart(readAcademyView(), readAcademyManualCollapsed(), false),
  );
  const academyCollapsedRef = useRef(academyCollapsed);
  academyCollapsedRef.current = academyCollapsed;
  const [academyWidth, setAcademyWidth] = useState<number | null>(() => readAcademyPanelWidth());
  const academyWidthRef = useRef(academyWidth);
  academyWidthRef.current = academyWidth;
  // A pop-out that waits because it would have covered the pointer or a click in progress.
  const academyPopOutPendingRef = useRef(false);
  const academyPointerRef = useRef<AcademyPointer | null>(null);
  useEffect(() => {
    setAcademyPanel(academyActive ? (prev) => prev ?? { cmd: null, film: null } : null);
    if (!academyActive) academyPopOutPendingRef.current = false;
  }, [academyActive]);
  const academyDockOpenRef = useRef(false);
  academyDockOpenRef.current = academyActive && academyPanel !== null;
  const [updateTelemetryConsent, setUpdateTelemetryConsent] = useState<boolean>(() => readUpdateTelemetryConsent());
  const [usageCounterEnabled, setUsageCounterEnabled] = useState<boolean>(() => readUsageCounterEnabled());
  const [suppressDefaultAppPrompt, setSuppressDefaultAppPrompt] = useState<boolean>(() => readSuppressDefaultAppPrompt());
  const [fileAssocStatus, setFileAssocStatus] = useState<FileAssociationStatusResponse | null>(null);
  const fileAssocStatusRef = useRef<FileAssociationStatusResponse | null>(null);
  fileAssocStatusRef.current = fileAssocStatus;
  const [fileAssocLoading, setFileAssocLoading] = useState<boolean>(false);
  const [fileAssocBusy, setFileAssocBusy] = useState<boolean>(false);
  const [fileAssocMessage, setFileAssocMessage] = useState<string | null>(null);
  const [isFileDragActive, setIsFileDragActive] = useState<boolean>(false);
  const fileDragDepthRef = useRef(0);
  const startupAssocCheckedRef = useRef(!defaults.configured);
  useEffect(() => {
    setCommandLearningEnabled(commandLearningHints);
  }, [commandLearningHints]);
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === DEFAULT_DRAWING_FORMAT_STORAGE_KEY) {
        setDefaultDrawingFormat(readDefaultDrawingFormat());
      } else if (e.key === SHOW_PREVIEW_FEATURES_STORAGE_KEY) {
        setShowPreviewFeatures(readShowPreviewFeatures());
      } else if (e.key === HIDDEN_RIBBON_TABS_STORAGE_KEY) {
        setHiddenRibbonTabs(readHiddenRibbonTabs());
      } else if (e.key === COMMAND_LEARNING_HINTS_STORAGE_KEY) {
        setCommandLearningHints(readCommandLearningHints());
      } else if (e.key === COMMAND_COMMA_STORAGE_KEY) {
        setCommandComma(readCommandCommaMode());
      } else if (e.key === ACADEMY_MODE_STORAGE_KEY) {
        setAcademyMode(readAcademyMode());
      } else if (e.key === ACADEMY_VIEW_STORAGE_KEY) {
        setAcademyView(readAcademyView());
      } else if (e.key === ACADEMY_PANEL_WIDTH_STORAGE_KEY) {
        setAcademyWidth(readAcademyPanelWidth());
      } else if (e.key === UPDATE_TELEMETRY_CONSENT_STORAGE_KEY) {
        const nextConsent = readUpdateTelemetryConsent();
        setUpdateTelemetryConsent(nextConsent);
        setAppUpdateTelemetryConsent(nextConsent);
      } else if (e.key === USAGE_COUNTER_ENABLED_STORAGE_KEY) {
        setUsageCounterEnabled(syncAppUsageCounterEnabledFromStorage());
      } else if (e.key === DEFAULT_APP_PROMPT_SUPPRESSED_KEY) {
        setSuppressDefaultAppPrompt(readSuppressDefaultAppPrompt());
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  const workspaceRef = useRef<HTMLElement>(null);
  const { tier: workspaceTier } = useWorkspaceLayout(workspaceRef);
  // Properties / Layers docks: side, pinned (docked) vs auto-hide, and open state are remembered per computer.
  // Until the user pins/unpins, Properties docks only on wide screens (Wave 1A laptop space budget).
  const [sidePanelLayout, setSidePanelLayout] = useState<SidePanelLayout>(readSidePanelLayout);
  // Window width (updated in the same resize handler that restores the docks), so the default pin state
  // never lags a frame behind and briefly turns a docked panel into an auto-hide flyout.
  const [isWideViewport, setIsWideViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= WORKSPACE_WIDE_MIN_PX : true,
  );
  const panelPinned: Record<SidePanelId, boolean> = {
    props: resolveSidePanelPinned('props', sidePanelLayout.props, isWideViewport),
    layers: resolveSidePanelPinned('layers', sidePanelLayout.layers, isWideViewport),
  };
  const panelPinnedRef = useRef(panelPinned);
  panelPinnedRef.current = panelPinned;
  const sidePanelLayoutRef = useRef(sidePanelLayout);
  sidePanelLayoutRef.current = sidePanelLayout;
  // Auto-hide is only used when the user unpinned a panel. The laptop default (Properties not pinned yet)
  // is a Wave 1A overlay drawer that stays open while you select on the canvas.
  const panelAutoHide: Record<SidePanelId, boolean> = {
    props: sidePanelLayout.props.pinned === false,
    layers: sidePanelLayout.layers.pinned === false,
  };
  const [showPropsPanel, setShowPropsPanel] = useState(() =>
    typeof window !== 'undefined'
      ? window.innerWidth > 720 &&
        resolveSidePanelPinned('props', sidePanelLayout.props, window.innerWidth >= WORKSPACE_WIDE_MIN_PX) &&
        sidePanelLayout.props.open
      : true,
  );
  const [showLayersPanel, setShowLayersPanel] = useState(() =>
    typeof window !== 'undefined'
      ? window.innerWidth > 720 &&
        resolveSidePanelPinned('layers', sidePanelLayout.layers, window.innerWidth >= WORKSPACE_WIDE_MIN_PX) &&
        sidePanelLayout.layers.open
      : true,
  );
  const [legacyChat, setLegacyChat] = useState(false);
  const [showAiPanel, setShowAiPanel] = useState(false);
  const [toolPanel, setToolPanel] = useState<{ id: ToolPanelId; tab?: string; openSeq?: number } | null>(null);
  const toolPanelSeqRef = useRef(0);
  /** Read by the window-width handler: does a tool panel / the Symbol Library hold the right column? */
  const toolPanelOpenRef = useRef(false);
  toolPanelOpenRef.current = toolPanel !== null;
  const symbolPaletteOpenRef = useRef(false);
  const showLayersPanelRef = useRef(showLayersPanel);
  showLayersPanelRef.current = showLayersPanel;
  const showPropsPanelRef = useRef(showPropsPanel);
  showPropsPanelRef.current = showPropsPanel;
  // The PDF dialog's choices per drawing while the app runs (plotChoices.ts): every way back to the dialog shows them
  // again on the same drawing, and another drawing never gets them without being told.
  const [plotMemory] = useState(() => new PlotChoiceMemory());
  const [uxOverlay, setUxOverlay] = useState<UxCanvasOverlay | null>(null);
  const uxOverlayRef = useRef<UxCanvasOverlay | null>(null);
  uxOverlayRef.current = uxOverlay;
  const [commandOutcome, setCommandOutcome] = useState<CommandOutcomeBanner | null>(null);
  const [smartDimDock, setSmartDimDock] = useState<HTMLDivElement | null>(null);
  /** Set below once the outcome bar helpers exist; Ctrl+X (declared earlier) uses it (laast-lag-besked-01). */
  const showLockedRefusalRef = useRef<((cmd: string, split: Pick<LockedSplit, 'locked' | 'layers'>) => void) | null>(null);
  const outcomeSeqRef = useRef(0);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmDialogRequest | null>(null);
  // slet-lag-spoerg-01: × on a layer with objects asks Delete / Move / Cancel first.
  const [layerDeleteRequest, setLayerDeleteRequest] = useState<LayerDeleteRequest | null>(null);
  const rightDockBeforeToolRef = useRef<{ layers: boolean; symbols: boolean }>({ layers: false, symbols: false });
  const layersHiddenForSymbolsRef = useRef(false);
  const [isNarrowViewport, setIsNarrowViewport] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth <= 720 : false,
  );
  useEffect(() => {
    // Only user intent is saved: phone-width drawers, and Layers parked for the Script console or the
    // AI assistant, keep the last saved open state instead of overwriting it with "closed".
    const stored = readSidePanelLayout();
    const narrow = typeof window !== 'undefined' && window.innerWidth <= 720;
    const layersParked =
      layersHiddenForScriptsRef.current ||
      layersHiddenForAiRef.current ||
      layersHiddenForSymbolsRef.current ||
      rightDockBeforeToolRef.current.layers;
    const openFor = (id: SidePanelId, visible: boolean, parked: boolean) =>
      !narrow && !parked && panelPinnedRef.current[id] ? visible : stored[id].open;
    writeSidePanelLayout({
      props: { ...sidePanelLayout.props, open: openFor('props', showPropsPanel, false) },
      layers: { ...sidePanelLayout.layers, open: openFor('layers', showLayersPanel, layersParked) },
    });
  }, [sidePanelLayout, showPropsPanel, showLayersPanel, showAiPanel]);
  // Two auto-hide panels on the same edge share one flyout slot: opening one slides the other away.
  const prevSidePanelVisibleRef = useRef({ props: showPropsPanel, layers: showLayersPanel });
  useEffect(() => {
    const prev = prevSidePanelVisibleRef.current;
    prevSidePanelVisibleRef.current = { props: showPropsPanel, layers: showLayersPanel };
    const { props, layers } = sidePanelLayout;
    const pinned = panelPinnedRef.current;
    if (pinned.props || pinned.layers || props.side !== layers.side || !showPropsPanel || !showLayersPanel) return;
    const closing: SidePanelId = !prev.props ? 'layers' : 'props';
    if (prev[closing === 'layers' ? 'props' : 'layers']) return;
    const a = document.activeElement;
    if (a instanceof HTMLElement && a.closest(`[data-side-panel="${closing}"]`)) a.blur(); // commit before unmount
    if (closing === 'layers') setShowLayersPanel(false);
    else setShowPropsPanel(false);
  }, [showPropsPanel, showLayersPanel, sidePanelLayout]);
  const toggleSidePanelPin = useCallback((id: SidePanelId) => {
    const next = !panelPinnedRef.current[id];
    setSidePanelLayout((l) => ({ ...l, [id]: { ...l[id], pinned: next } }));
  }, []);
  const swapSidePanelSide = useCallback((id: SidePanelId) => {
    setSidePanelLayout((l) => ({ ...l, [id]: { ...l[id], side: l[id].side === 'left' ? 'right' : 'left' } }));
  }, []);
  const closePropsPanel = useCallback(() => setShowPropsPanel(false), []);
  // A double-click asks Properties to put the cursor in an object's field (see handleDoubleClickEdit).
  const [propsEditFocus, setPropsEditFocus] = useState<{ id: string; edit: DoubleClickEdit; nonce: number } | null>(null);
  const [activeTableCell, setActiveTableCell] = useState<{ entityId: string; row: number; col: number } | null>(null);
  const closeLayersPanel = useCallback(() => setShowLayersPanel(false), []);
  // The user's own open or close of Properties is remembered at every desktop width. Until the user pins it,
  // Properties is not docked on laptop-size windows, so the save effect above keeps the stored open state there.
  // Without this, Properties closed at 1280 px came back by itself when the window got wider.
  const propsOpenedAtLaptopRef = useRef(false);
  const rememberPropsOpen = useCallback((open: boolean) => {
    if (typeof window === 'undefined') return;
    // Properties the user opened on a laptop-size window stays open when the window gets wider and back again.
    propsOpenedAtLaptopRef.current = open && window.innerWidth < WORKSPACE_WIDE_MIN_PX;
    if (window.innerWidth <= 720) return;
    const stored = readSidePanelLayout();
    if (stored.props.open !== open) writeSidePanelLayout({ ...stored, props: { ...stored.props, open } });
  }, []);
  /** ✕, Esc in the panel and the Ribbon button close Properties the same way. */
  const closePropsPanelByUser = useCallback(() => {
    rememberPropsOpen(false);
    setShowPropsPanel(false);
  }, [rememberPropsOpen]);
  // Phone drawers always overlay the canvas and stay until closed, so auto-hide only applies on wider screens.
  useSidePanelAutoHide(
    'props',
    sidePanelLayout.props.side,
    showPropsPanel && panelAutoHide.props && !isNarrowViewport,
    closePropsPanel,
  );
  useSidePanelAutoHide(
    'layers',
    sidePanelLayout.layers.side,
    showLayersPanel && panelAutoHide.layers && !isNarrowViewport,
    closeLayersPanel,
  );
  // Scripts & Macros dock (APPLOAD / SCRIPT / JSRUN): docked beside the canvas so results stay visible.
  const [scriptConsole, setScriptConsole] = useState<{ open: boolean; lang: ScriptLang }>({ open: false, lang: 'lisp' });
  // A fresh intent also handles repeating the same ribbon command in an open console.
  const [scriptAiSignal, setScriptAiSignal] = useState<{ withAi: boolean }>();
  const [scriptBuffers, setScriptBuffers] = useState<Record<ScriptLang, ScriptBuffer>>(() => ({
    scr: { code: SCRIPT_EXAMPLES.scr[0].code },
    lisp: { code: SCRIPT_EXAMPLES.lisp[0].code },
    js: { code: SCRIPT_EXAMPLES.js[0].code },
  }));
  const layersHiddenForScriptsRef = useRef(false);
  const layersHiddenForAiRef = useRef(false);
  const openScriptConsole = useCallback((lang: ScriptLang, withAi = false) => {
    if (ENABLE_MCP) setScriptAiSignal({ withAi });
    setScriptConsole({ open: true, lang });
    // Keep the canvas wide enough to see the result: park the Layers dock on smaller screens.
    if (typeof window !== 'undefined' && window.innerWidth <= 1600) {
      setShowLayersPanel((v) => {
        if (v) layersHiddenForScriptsRef.current = true;
        return false;
      });
      // Layers parked by the AI assistant stays parked for the console instead of returning beside it.
      if (layersHiddenForAiRef.current) {
        layersHiddenForAiRef.current = false;
        layersHiddenForScriptsRef.current = true;
      }
      setShowAiPanel(false);
    }
  }, []);
  /** `forResult`: closed to show a script's result. On phone-width screens the Layers drawer would overlay
   *  that result, so it is not brought back then (Layers stays one click away). */
  const closeScriptConsole = useCallback((forResult?: boolean) => {
    setScriptConsole((c) => ({ ...c, open: false }));
    if (layersHiddenForScriptsRef.current) {
      layersHiddenForScriptsRef.current = false;
      const narrow = typeof window !== 'undefined' && window.innerWidth <= 720;
      if (!(forResult === true && narrow) && panelPinnedRef.current.layers) setShowLayersPanel(true);
    }
    // Phone width: the Properties drawer overlays the canvas too, so it steps aside for the result as well.
    if (forResult === true && typeof window !== 'undefined' && window.innerWidth <= 720) setShowPropsPanel(false);
  }, []);
  // ALIASEDIT shortcuts saved for every drawing on this computer (acad.pgp equivalent).
  const [userAliases, setUserAliasesState] = useState<Record<string, string>>(() => readUserAliases());
  const setUserAliases = useCallback((next: Record<string, string>) => {
    setUserAliasesState(writeUserAliases(next));
  }, []);
  const focusSidePanel = useCallback((id: SidePanelId, target: 'control' | 'panel' = 'control') => {
    requestAnimationFrame(() => {
      const panel = document.querySelector<HTMLElement>(`[data-side-panel="${id}"]`);
      if (!panel) return;
      // Entering an auto-hide field uses the first Escape to leave the field instead of closing the panel.
      if (target === 'panel') {
        panel.focus({ preventScroll: true });
        return;
      }
      // Focus the first non-text control (e.g. Layer <select> when objects are selected) or the panel container
      // itself when empty, so a second Ctrl+1 immediately toggles Properties closed instead of hitting a text input.
      const preferred = panel.querySelector<HTMLElement>(
        '.dock-body select:not([disabled]), .dock-body button:not([disabled])',
      );
      (preferred ?? panel).focus({ preventScroll: true });
    });
  }, []);
  const openPropsPanel = useCallback((focus = false) => {
    rememberPropsOpen(true);
    setShowPropsPanel(true);
    if (typeof window !== 'undefined' && window.innerWidth <= 720) {
      setShowLayersPanel(false);
      setShowAiPanel(false);
    }
    if (focus) focusSidePanel('props');
  }, [rememberPropsOpen, focusSidePanel]);
  /** An explicit Layers open supersedes every temporary parking of the Layers dock. */
  const clearLayersParking = useCallback(() => {
    layersHiddenForAiRef.current = false;
    layersHiddenForScriptsRef.current = false;
    layersHiddenForSymbolsRef.current = false;
    rightDockBeforeToolRef.current.layers = false;
  }, []);
  /** Only a docked Layers on the right edge (or a phone drawer) competes with the other right-edge docks. */
  const layersTakesRightDock = () =>
    (panelPinnedRef.current.layers && sidePanelLayoutRef.current.layers.side === 'right') ||
    (typeof window !== 'undefined' && window.innerWidth <= 720);
  const openLayersPanel = useCallback(() => {
    clearLayersParking();
    setShowLayersPanel(true);
    if (typeof window !== 'undefined' && window.innerWidth <= 1600 && layersTakesRightDock()) {
      setToolPanel(null);
      setUxOverlay(null);
      setSymbolPaletteOpen(false);
      setShowAiPanel(false);
    }
    if (typeof window !== 'undefined' && window.innerWidth <= 720) setShowPropsPanel(false);
  }, [clearLayersParking]);
  const togglePropsPanel = useCallback(() => {
    setShowPropsPanel((v) => {
      const next = !v;
      rememberPropsOpen(next);
      if (next && typeof window !== 'undefined' && window.innerWidth <= 720) {
        setShowLayersPanel(false);
        setShowAiPanel(false);
      }
      return next;
    });
  }, [rememberPropsOpen]);
  const toggleLayersPanel = useCallback(() => {
    clearLayersParking();
    const takesDock = layersTakesRightDock();
    setShowLayersPanel((v) => {
      const next = !v;
      if (!takesDock) {
        // A flyout / drawer or a left-edge dock does not need the right dock slot.
      } else if (next && typeof window !== 'undefined' && window.innerWidth < WORKSPACE_WIDE_MIN_PX) {
        setToolPanel(null);
        setUxOverlay(null);
        setSymbolPaletteOpen(false);
        setShowAiPanel(false);
      } else if (next && typeof window !== 'undefined' && window.innerWidth <= 1440) {
        setShowAiPanel(false);
      }
      if (next && typeof window !== 'undefined' && window.innerWidth <= 720) setShowPropsPanel(false);
      return next;
    });
  }, [clearLayersParking]);
  /** Layers stepped aside for the AI assistant (<= 1440 px); it comes back when the assistant closes. */
  const parkLayersForAi = useCallback(() => {
    setShowLayersPanel((v) => {
      if (v) layersHiddenForAiRef.current = true;
      return false;
    });
  }, []);
  const openAiPanel = useCallback(() => {
    setShowAiPanel(true);
    if (typeof window !== 'undefined') {
      if (window.innerWidth <= 1440) parkLayersForAi();
      if (window.innerWidth <= 720) setShowPropsPanel(false);
    }
  }, [parkLayersForAi]);
  const toggleAiPanel = useCallback(() => {
    setShowAiPanel((v) => {
      const next = !v;
      if (next && typeof window !== 'undefined') {
        if (window.innerWidth <= 1440) parkLayersForAi();
        if (window.innerWidth <= 720) setShowPropsPanel(false);
      }
      return next;
    });
  }, [parkLayersForAi]);
  useEffect(() => {
    if (showAiPanel || !layersHiddenForAiRef.current) return;
    layersHiddenForAiRef.current = false;
    if (window.innerWidth > 720 && panelPinnedRef.current.layers) setShowLayersPanel(true);
  }, [showAiPanel]);
  const wasNarrowRef = useRef(typeof window !== 'undefined' ? window.innerWidth <= 720 : false);
  const wasWideRef = useRef(typeof window !== 'undefined' ? window.innerWidth >= WORKSPACE_WIDE_MIN_PX : true);
  const wasUpTo1600Ref = useRef(typeof window !== 'undefined' ? window.innerWidth <= 1600 : false);
  useEffect(() => {
    const onResize = () => {
      const narrow = window.innerWidth <= 720;
      if (narrow && !wasNarrowRef.current) {
        setShowPropsPanel(false);
        setShowLayersPanel(false);
        setShowAiPanel(false);
      } else if (!narrow && wasNarrowRef.current) {
        // Back to a desktop-size window: bring back the saved docked layout.
        const saved = readSidePanelLayout();
        const wide = window.innerWidth >= WORKSPACE_WIDE_MIN_PX;
        setShowPropsPanel(resolveSidePanelPinned('props', saved.props, wide) && saved.props.open);
        setShowLayersPanel(resolveSidePanelPinned('layers', saved.layers, wide) && saved.layers.open);
      }
      const wide = window.innerWidth >= WORKSPACE_WIDE_MIN_PX;
      if (!narrow && !wasNarrowRef.current && wide !== wasWideRef.current) {
        // Crossing the laptop/desktop line with Properties on its screen-size default: docked & open on
        // wide screens (as saved), collapsed to its tab on laptops, never a surprise overlay. Properties the
        // user opened on the laptop-size window stays open there.
        const saved = readSidePanelLayout();
        if (saved.props.pinned === null) {
          setShowPropsPanel(saved.props.open && (wide || propsOpenedAtLaptopRef.current));
        }
      }
      // Narrowing to 1600 px or less with a tool panel (QuickCalc ...) or the Symbol Library open applies
      // the same rule as opening it there: they share the one right column, and Layers waits until they close.
      const upTo1600 = window.innerWidth <= 1600;
      if (!narrow && upTo1600 && !wasUpTo1600Ref.current && layersTakesRightDock()) {
        // Layers state is not changed earlier in this call: the narrow → desktop branch above never
        // crosses 1600 px from above.
        if (toolPanelOpenRef.current) {
          if (showLayersPanelRef.current) rightDockBeforeToolRef.current.layers = true;
          setShowLayersPanel(false);
        } else if (symbolPaletteOpenRef.current) {
          if (showLayersPanelRef.current) layersHiddenForSymbolsRef.current = true;
          setShowLayersPanel(false);
        }
      }
      wasUpTo1600Ref.current = upTo1600;
      wasWideRef.current = wide;
      wasNarrowRef.current = narrow;
      setIsNarrowViewport(narrow);
      setIsWideViewport(wide);
    };
    // A placement may precede the resize event. Settle the responsive docks
    // before CadCanvas measures the viewport for this mouse event.
    const syncDockLayout = () => {
      if ((window.innerWidth <= 720) !== wasNarrowRef.current ||
          (window.innerWidth >= WORKSPACE_WIDE_MIN_PX) !== wasWideRef.current ||
          (window.innerWidth <= 1600) !== wasUpTo1600Ref.current) {
        flushSync(onResize);
      }
    };
    window.addEventListener('resize', syncDockLayout);
    window.addEventListener('mousedown', syncDockLayout, true);
    window.addEventListener('mouseup', syncDockLayout, true);
    return () => {
      window.removeEventListener('resize', syncDockLayout);
      window.removeEventListener('mousedown', syncDockLayout, true);
      window.removeEventListener('mouseup', syncDockLayout, true);
    };
  }, []);
  const [showHistory, setShowHistory] = useState(false);
  const [dialog, setDialog] = useState<ActiveDialog>(null);
  const publishFromPlotRef = useRef(false);
  useEffect(() => {
    if (dialog !== 'layouts') publishFromPlotRef.current = false;
  }, [dialog]);
  /** Read by async handlers that finish after the user may have closed or switched dialogs. */
  const dialogRef = useRef<ActiveDialog>(null);
  dialogRef.current = dialog;
  /** Docked Symbol Library palette (TOOLPALETTES) — stays open while stamping symbols */
  const [symbolPaletteOpen, setSymbolPaletteOpen] = useState(false);
  symbolPaletteOpenRef.current = symbolPaletteOpen;
  useEffect(() => {
    // However the Symbol Library closes (x, Esc, ...), a Layers dock it parked comes back if pinned.
    if (symbolPaletteOpen || !layersHiddenForSymbolsRef.current) return;
    layersHiddenForSymbolsRef.current = false;
    if (window.innerWidth > 720 && panelPinnedRef.current.layers) setShowLayersPanel(true);
  }, [symbolPaletteOpen]);
  const [placingSymbol, setPlacingSymbol] = useState<{ key: string; label: string; sourceName: string } | null>(null);
  // ENGRAVETEXT batch studio parked (mounted, hidden) while ENGRAVEPLACE runs on the canvas; it comes back afterwards.
  const engravingSettings = useRef(new Map<string, EngravePreferences>());
  useEffect(() => {
    for (const id of engravingSettings.current.keys()) {
      if (!tabs.some(tab => tab.tabId === id)) engravingSettings.current.delete(id);
    }
  }, [tabs]);
  const [engraveParked, setEngraveParked] = useState(false);
  // Illustrator → Laser studio stepped aside after Apply with other files still open: mounted, not modal, result visible.
  const [aiLaserParked, setAiLaserParked] = useState(false);
  useEffect(() => {
    // AILASER started again while parked: bring the same studio (with its files) back instead of a hidden modal.
    if (aiLaserParked && dialog === 'aiToLaser') {
      setAiLaserParked(false);
      // …on the drawing it was opened on (council R1: Apply must never write into another tab).
      returnToAiLaserTab();
    }
  }, [aiLaserParked, dialog]); // eslint-disable-line react-hooks/exhaustive-deps
  // Drawing tab the ENGRAVETEXT studio was opened on: its "open drawing" row only acts on that tab.
  const [engraveTabId, setEngraveTabId] = useState<string | null>(null);
  // Drawing tab the Illustrator → Laser studio was opened on: "Back to the studio" returns to it.
  const [aiLaserTabId, setAiLaserTabId] = useState<string | null>(null);
  const [aiLaserNotice, setAiLaserNotice] = useState<{ id: number; text: string; resetApplied?: boolean } | null>(null);
  // Audit & Fix and Pre-Export Check explicitly choose the drawing instead of merely suggesting it.
  const [aiLaserLoadDrawing, setAiLaserLoadDrawing] = useState(false);
  const returnToAiLaserTab = () => {
    if (aiLaserTabId === null || aiLaserTabId === currentTabIdRef.current) return;
    const index = tabsRef.current.findIndex((t) => t.tabId === aiLaserTabId);
    if (index >= 0) {
      setActiveTabIdx(index);
      return;
    }
    // Its drawing was closed meanwhile: the studio now works on the open drawing — say so (council R2).
    setAiLaserTabId(currentTabIdRef.current);
    // Shown inside the studio, which comes back right now — a canvas notice would sit behind it (council R3).
    // What was applied went away with that drawing: no row stays marked as applied (laser-heal-ux-01).
    setAiLaserNotice((n) => ({ id: (n?.id ?? 0) + 1, text: trUi('The drawing Laser Studio was opened on has been closed, and with it what you applied there. Apply now adds to the drawing that is open now. Ctrl+Z undoes it.', uiLang), resetApplied: true }));
  };
  const [dialogTab, setDialogTab] = useState<string | undefined>(undefined);
  // CNC / CAM Studio → 2D Nesting with the router's gap, or the earlier nest to repeat with it (cam-tommer-afstand-01).
  const [nestRouterStart, setNestRouterStart] = useState<NestAgainRequest | { gap: number } | null>(null);
  useEffect(() => {
    if (dialog !== 'nesting') setNestRouterStart(null);
  }, [dialog]);
  const [commandStartSeq, setCommandStartSeq] = useState(0);
  useEffect(() => {
    notifyActiveCommandChanged(activeCommand?.name ?? null);
    if (activeCommand?.name && shouldDismissMenusOnCommand(activeCommand.name)) {
      setCommandStartSeq((n) => n + 1);
    }
  }, [activeCommand?.name]);
  useEffect(() => {
    notifyModalStateChanged(dialog !== null && dialog !== 'parameters' && dialog !== 'constraints');
  }, [dialog]);
  /** Single-drawing placement: the studio is parked too (row edits kept) but only comes back when Esc cancels. */
  const engraveParkRef = useRef<{ single: boolean; pendingCommit: boolean } | null>(null);
  useEffect(() => {
    if (!engraveParked || activeCommand?.name === ENGRAVE_PLACE_COMMAND || !engraveParkRef.current || engraveParkRef.current.pendingCommit) return;
    // Cancelling leaves the studio and its row edits intact, even after camera changes.
    engraveParkRef.current = null;
    setEngraveParked(false);
    if (dialog === null) setDialog('engrave');
  }, [engraveParked, activeCommand?.name, dialog]);
  const [blockCreateDraft, setBlockCreateDraft] = useState<BlockCreateDraft | null>(null);
  const [pendingPlotWindow, setPendingPlotWindow] = useState<{ tabId: string; box: { minX: number; minY: number; maxX: number; maxY: number } } | null>(null);
  const plotWindowReturnRef = useRef<{ tabId: string; returnSpace: string; returnDialogTab?: string } | null>(null);
  const plotReturnSourceRef = useRef<{ tabId: string; sourceId: string } | null>(null);
  const restorePlotSpaceRef = useRef<((space: string) => void) | null>(null);
  const [mtextDraft, setMtextDraft] = useState<MTextDraft | null>(null);
  const [layerStatesExpanded, setLayerStatesExpanded] = useState(false);
  const [pickedArrayCenter, setPickedArrayCenter] = useState<{ x: number; y: number; seq: number } | null>(null);
  const [pickedArrayPathId, setPickedArrayPathId] = useState<{ id: string; seq: number } | null>(null);
  // Keep live cursor coordinates & active tracking ray in refs so mouse movement triggers ZERO root <App /> re-renders!
  const cursorWorldRef = useRef<Point2D>({ x: 0, y: 0 });
  const trackingAnchorRef = useRef<TrackingGuideAnchor | null>(null);
  const cursorListenersRef = useRef<Set<(pt: Point2D) => void>>(new Set());
  const handleCursorMove = useCallback((pt: Point2D, snapRes?: SnapResult | null) => {
    cursorWorldRef.current = pt;
    trackingAnchorRef.current = snapRes ? extractTrackingGuideAnchor(snapRes, pt) : null;
    for (const listener of cursorListenersRef.current) listener(pt);
  }, []);
  useEffect(() => {
    trackingAnchorRef.current = null;
  }, [activeCommand?.name, activeCommand?.step, activeCommand?.mode]);
  const subscribeCursorWorld = useCallback((listener: (pt: Point2D) => void) => {
    cursorListenersRef.current.add(listener);
    return () => {
      cursorListenersRef.current.delete(listener);
    };
  }, []);
  const [clipboard, setClipboard] = useState<ClipboardPayload | null>(null);
  const [cancelToken, setCancelToken] = useState(0);
  const [gripCancelToken, setGripCancelToken] = useState(0);
  const [zoomSignal, setZoomSignal] = useState<{
    id: number;
    kind: 'extents' | 'window';
    p1?: Point2D;
    p2?: Point2D;
    onlyIfClipped?: boolean;
    onFrame?: (camera: CameraState) => void;
    sheetMm?: boolean;
  } | null>(null);
  const [activePaneZoom, setActivePaneZoom] = useState<number>(0.54);
  // Isolated per-window instance ID computed STRICTLY ONCE on mount (never runs on re-renders!).
  // Also detaches any prior own-window crash snapshot into a separate `rec_...` slot so a second F5,
  // clean save, or new edit in this window NEVER destroys an unrecovered drawing!
  const [initialInstanceState] = useState<{ id: string; detachedId: string | null; bootQueue: AnyRecoverableAutosave[] }>(() => {
    const id = getOrCreateInstanceId();
    // The durable (IndexedDB) copy of this window is detached into the same slot later (gendan-varig-kopi-01).
    const detachedId = detachOwnAutosaveForRecovery(id);
    return { id, detachedId, bootQueue: listRecoverableAutosaves(id) };
  });
  const instanceIdRef = useRef<string>(initialInstanceState.id);
  const [bootRecoveryQueue, setBootRecoveryQueue] = useState<AnyRecoverableAutosave[]>(initialInstanceState.bootQueue);
  const dismissedRecoveryIdsRef = useRef<Set<string>>(new Set());
  const quotaWarnedRef = useRef<boolean>(false);
  /** Set once the notice that this window has no crash-safe (IndexedDB) recovery copy was shown (gendan-varig-kopi-01). */
  const durableWarnedRef = useRef<boolean>(false);
  /** Set once "too large for a recovery copy" was shown; cleared when a recovery copy is stored again. */
  const tooLargeWarnedRef = useRef<boolean>(false);
  /** The recovery copy a save scheduled for the drawings still unsaved, until it settles. */
  const scheduledAutosaveRef = useRef<Promise<unknown> | null>(null);
  /** True once this window's boot-time detach of any prior own-window IDB crash copy has finished. */
  const ownBootDetachDoneRef = useRef<boolean>(false);
  /** True while this window has written a recovery copy under its own instanceId since boot/last clear. */
  const ownAutosaveWrittenRef = useRef<boolean>(false);
  /** True after the user confirmed "Close without saving" in the desktop close dialog, so pagehide never rewrites it. */
  const discardedOnWindowCloseRef = useRef<boolean>(false);
  const clearOwnRecoveryCopyRef = useRef<(alsoUnmarkLive?: boolean) => Promise<void>>(() => Promise.resolve());
  // gendan-besked-01: one start-card line per unsaved drawing, newest copy first.
  const recoveryCacheRef = useRef<RecoveryRowCache>(new Map());
  const dismissedRowKeysRef = useRef<Set<string>>(new Set());
  const [recoveryRowsRev, setRecoveryRowsRev] = useState(0);
  const [damagedSlotIds, setDamagedSlotIds] = useState<ReadonlySet<string>>(() => new Set());
  const recoveryRowsList = useMemo(() => {
    void recoveryRowsRev;
    return recoveryRows(bootRecoveryQueue, recoveryCacheRef.current)
      .filter((r) => !dismissedRowKeysRef.current.has(r.key) && !dismissedRecoveryIdsRef.current.has(r.slot.id))
      // One name style, like the tabs: a drawing without a file gets the default extension (User Test R2).
      .map((r) => ({
        ...r,
        name: /\.(dwg|dxf|f2d|dwt|json)$/i.test(r.name) ? r.name : formatDrawingFileName(r.name, defaultDrawingFormat),
        ...(damagedSlotIds.has(r.slot.id) ? { damaged: true } : {}),
      }));
  }, [bootRecoveryQueue, damagedSlotIds, recoveryRowsRev, defaultDrawingFormat]);
  const hasAutosave = recoveryRowsList.length > 0;
  const hasAutosaveRef = useRef(hasAutosave);
  hasAutosaveRef.current = hasAutosave;
  /** auto: shown at start while the start drawing is untouched; open: asked for; closed: Later / dismissed. */
  const [recoveryView, setRecoveryView] = useState<'auto' | 'open' | 'closed'>('auto');
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [recoveryStatus, setRecoveryStatus] = useState<RecoveryStatus | null>(null);
  const [recoveryNotice, setRecoveryNotice] = useState<string | null>(null);

  const cliInputRef = useRef<HTMLInputElement>(null);
  const cliActions = useRef<CommandBarActions>(null);
  // A keystroke invalidates the overlay only. Avoid re-rendering the app and large selection panels.
  const draftSink = useRef<((text: string) => void) | null>(null);
  const forwardDraft = useCallback((text: string) => draftSink.current?.(text), []);
  /** Late-bound command runner for dialogs/host actions created before `runCommandByName`. */
  const runCommandByNameRef = useRef<((name: string, fromCli?: boolean) => void) | null>(null);
  /** ISOLINK: a direct edit of this linked iso view was undone in the last commit; offer its link actions. */
  const pendingIsoLinkManageRef = useRef<{ tabId: string; result: CommandActionResult } | null>(null);
  /** Late-bound `applyActionResult` (the ISOLINK actions are shown from the commit-settle effect declared before it). */
  const applyActionResultRef = useRef<((res: CommandActionResult, preserveActiveCommand?: boolean, suppressResume?: boolean) => void) | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const templateInputRef = useRef<HTMLInputElement>(null);
  // seneste-filer-web: Recent Drawings, kept only in this browser (see recentDrawings.ts). Empty in the desktop app.
  const [recentEntries, setRecentEntries] = useState<RecentEntry[]>([]);
  useEffect(() => subscribeRecentDrawings(setRecentEntries), []);
  const recentEntriesRef = useRef(recentEntries);
  recentEntriesRef.current = recentEntries;
  /** How a file being opened was found: its handle from the browser, or the Recent Drawings line it came from. */
  const recentOpenRef = useRef(new WeakMap<File, { handle?: FileSystemFileHandle; entry?: RecentEntry; copy?: boolean }>());
  /** Suppress duplicate saves only after confirmation, so "Not yet" leaves Save available for a retry. */
  const downloadedRef = useRef(new Map<string, { name: string; rev: number }>());
  /** File names already downloaded in this browser: the browser numbers the next one. */
  const downloadedNamesRef = useRef(new Set<string>());
  const [recentProblem, setRecentProblem] = useState<{ entry: RecentEntry; kind: 'missing' | 'denied' } | null>(null);
  const [newerCopy, setRecentNewer] = useState<{ tabId: string; entry: RecentEntry; name: string; fileTime: number } | null>(null);
  const rememberOpenedRef = useRef<(file: File, origin: SaveOrigin | undefined, hash: string | null, tabId: string) => void>(() => {});
  const openFilesDialogRef = useRef<(onCancel?: () => void) => void>(() => fileInputRef.current?.click());
  const imageInputRef = useRef<HTMLInputElement>(null);
  const pdfImportInputRef = useRef<HTMLInputElement>(null);
  const pdfAttachInputRef = useRef<HTMLInputElement>(null);
  const svgImportInputRef = useRef<HTMLInputElement>(null);
  const aiImportInputRef = useRef<HTMLInputElement>(null);
  const chosenUiLang = setup?.language ?? defaults.language;
  const localeRev = useSyncExternalStore(subscribeAppLocale, getAppLocaleRevision, getAppLocaleRevision);
  void localeRev;
  // A language is shown only once its texts are loaded. Language changes load first (handleSelectLanguage), so this
  // is English only when the chosen language could not be fetched at start (offline, never stored): never a mix.
  const uiLang: AppLanguage = isAppLanguageLoaded(chosenUiLang) ? chosenUiLang : 'en';
  useEffect(() => {
    if (typeof document !== 'undefined') document.documentElement.lang = appLanguageTag(uiLang);
  }, [uiLang]);
  const defaultsRef = useRef(defaults);
  defaultsRef.current = defaults;
  const welcomeLoadedLangRef = useRef<AppLanguage | null>(null);
  const saveDefaults = useCallback((prefs: StartupPreferences) => {
    const saved = {...prefs, configured: true};
    saveStartupPreferences(saved);
    setDefaults(saved);
    setWelcome(null);
  }, []);
  const confirmWelcome = useCallback((prefs: StartupPreferences) => {
    saveDefaults({...prefs, welcomeConfirmed: true});
  }, [saveDefaults]);
  // A language picked in Quick setup is shown once its texts are loaded. Closing the setup before then (Skip, Start
  // drawing, Restore, Esc) keeps the choice: it is saved as soon as the texts arrive. Cancel drops it.
  const welcomeLanguageRef = useRef<{ language: AppLanguage; keep: boolean } | null>(null);
  const [welcomeLanguage, setWelcomeLanguage] = useState<AppLanguage | null>(null);
  const keepWelcomeLanguage = useCallback(() => {
    if (welcomeLanguageRef.current) welcomeLanguageRef.current.keep = true;
    setWelcomeLanguage(null);
  }, []);
  const dropWelcomeLanguage = useCallback(() => {
    welcomeLanguageRef.current = null;
    setWelcomeLanguage(null);
  }, []);
  const propsDockControls = useMemo(
    () =>
      buildDockHeaderControls('props', sidePanelLayout.props.side, panelPinned.props, uiLang, toggleSidePanelPin, swapSidePanelSide),
    [sidePanelLayout.props.side, panelPinned.props, uiLang, toggleSidePanelPin, swapSidePanelSide],
  );
  const layersDockControls = useMemo(
    () =>
      buildDockHeaderControls('layers', sidePanelLayout.layers.side, panelPinned.layers, uiLang, toggleSidePanelPin, swapSidePanelSide),
    [sidePanelLayout.layers.side, panelPinned.layers, uiLang, toggleSidePanelPin, swapSidePanelSide],
  );
  // Parametric: constraint selected on the canvas, and requests to select one from the Parameters list
  const [canvasSelectedConstraintId, setCanvasSelectedConstraintId] = useState<string | null>(null);
  const [constraintFocusRequest, setConstraintFocusRequest] = useState<{ id: string; nonce: number } | null>(null);
  const redlinesInputRef = useRef<HTMLInputElement>(null);
  const xrefInputRef = useRef<HTMLInputElement>(null);
  const reloadXrefTargetIdRef = useRef<string | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const activeTabElRef = useRef<HTMLDivElement>(null);
  const tabsMenuBtnRef = useRef<HTMLButtonElement>(null);
  const newTemplateBtnRef = useRef<HTMLButtonElement>(null);
  const [templateMenuState, setTemplateMenuState] = useState<{
    open: boolean;
    anchorRect: DOMRect | null;
    position: { x: number; y: number } | null;
  }>({ open: false, anchorRect: null, position: null });
  const [batchExportInitialFormat, setBatchExportInitialFormat] = useState<BatchExportFormat>('pdf-merged');
  /** The tab Rename Drawing was opened for, by id (every entry point binds it; see the effect below). */
  const [renameTabId, setRenameTabId] = useState<string | null>(null);
  const [closeConfirmState, setCloseConfirmState] = useState<{
    mode: 'all' | 'others';
    /** Close Others: the tab to keep, by id (tabs can open or close while the question is open). */
    keepTabId?: string;
    unsavedTabs: FileTabSummary[];
    totalToClose: number;
  } | null>(null);
  const [windowClosePrompt, setWindowClosePrompt] = useState<WindowClosePromptState | null>(null);
  const allowTauriCloseUnloadRef = useRef(false);
  const windowCloseControllerRef = useRef<WindowCloseController | null>(null);
  const writeAutosaveIfNewerRef = useRef<(tabId?: string, immediate?: boolean) => boolean>(() => false);
  const handleSaveAllRef = useRef<((options?: {
    onlyDirty?: boolean; preserveRecovery?: boolean; folder?: boolean; closing?: boolean; except?: string;
  }) => Promise<boolean>) | null>(null);
  const defaultDrawingFormatRef = useRef(defaultDrawingFormat);
  defaultDrawingFormatRef.current = defaultDrawingFormat;
  const [tabMenuState, setTabMenuState] = useState<{
    open: boolean;
    position: { x: number; y: number } | null;
    anchorRect: DOMRect | null;
    targetTabIdx: number | null;
  }>({ open: false, position: null, anchorRect: null, targetTabIdx: null });

  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;

  // When a drawing tab goes away (close, close all/others, blank tab replaced by an opened file), drop the cached
  // scene indexes that still pin its geometry so a closed large drawing is released right away.
  const liveTabIdsKey = tabs.map((t) => t.tabId).join('\n');
  const prevLiveTabIdsRef = useRef(liveTabIdsKey);
  // React retains the previous render (including the old canvas props) until the next commit.
  // Advance it once on removal, even if the user leaves the window idle after closing a tab.
  const [, finishTabClose] = React.useReducer((revision: number) => revision + 1, 0);
  useEffect(() => {
    const prevIds = prevLiveTabIdsRef.current.split('\n');
    prevLiveTabIdsRef.current = liveTabIdsKey;
    const liveIds = new Set(liveTabIdsKey.split('\n'));
    if (prevIds.every((id) => liveIds.has(id))) return;
    // Opening a file can also replace a pristine start tab. Only a close shrinks the
    // list or replaces the last drawing with a new blank one.
    if (tabsRef.current.length < prevIds.length || tabsRef.current[0]?.newDrawing) finishTabClose();
    const liveEntityArrays = new Set<CadDocument['entities']>();
    const addDocs = (docs: ReadonlyArray<CadDocument>) => {
      for (const d of docs) liveEntityArrays.add(d.entities);
    };
    for (const t of tabsRef.current) {
      addDocs([t.doc]);
      addDocs(t.undoStack);
      addDocs(t.redoStack);
      if (t.beditSession) {
        addDocs([t.beditSession.savedDoc]);
        addDocs(t.beditSession.undoStack);
        addDocs(t.beditSession.redoStack);
      }
    }
    pruneDocumentSceneIndexCache(liveEntityArrays);
    // A closed large drawing is garbage now, but V8 may keep it for minutes; on the desktop ask for a
    // collection so its memory is back before the next large file is opened.
    const usage = readJsHeapUsage();
    if (!usage || usage.usedJSHeapSize < 512 * 1024 * 1024) return;
    const timer = window.setTimeout(() => void relieveJsHeap(() => false, { maxWaitMs: 0 }), 1000);
    return () => window.clearTimeout(timer);
  }, [liveTabIdsKey]);

  const safeIdx = Math.min(activeTabIdx, tabs.length - 1);
  const currentTab = tabs[safeIdx];
  const recentNewer = newerCopy?.tabId === currentTab.tabId ? newerCopy : null;
  useEffect(() => {
    if (newerCopy && !tabs.some(t => t.tabId === newerCopy.tabId)) setRecentNewer(null);
  }, [newerCopy, tabs]);
  // DWG Compare's "Open drawing to compare →": stays on this drawing and compares with the opened one.
  const { startCompareOpen, compareOpened } = useCompareOpen({
    dialog, activeTabId: currentTab.tabId, tabIds: tabs.map((t) => t.tabId), fileInputRef, setActiveTabIdx,
    openFiles: (onCancel) => openFilesDialogRef.current(onCancel),
  });
  const currentTabRef = useRef(currentTab);
  currentTabRef.current = currentTab;
  useEffect(() => {
    plotMemory.syncTabs(tabs.map((t) => ({ tabId: t.tabId, fileName: t.sourceFileName })));
  }, [plotMemory, tabs]);
  const plotMemoryHandle = useMemo(
    () => bindPlotMemory(plotMemory, { tabId: currentTab.tabId, fileName: currentTab.sourceFileName }),
    [plotMemory, currentTab.tabId, currentTab.sourceFileName],
  );
  useEffect(() => { if(currentTab.editRevision>0 && !currentTab.example) progress('edit'); },[currentTab.tabId, currentTab.editRevision>0]);

  // File name shown on the active tab (also named in the feedback dialog, bank-f-039).
  const activeTabFileName = currentTab ? currentTab.sourceFileName ?? formatDrawingFileName(currentTab.doc.name, defaultDrawingFormat) : null;
  // Window / browser-tab title: active drawing, unsaved marker and the Desk2D version.
  const windowTitle = currentTab
    ? buildAppWindowTitle({
        fileName: activeTabFileName ?? undefined,
        dirty: currentTab.dirty || Boolean(currentTab.beditSession?.dirty),
        version: APP_VERSION,
      })
    : buildAppWindowTitle({ version: APP_VERSION });
  useEffect(() => {
    applyAppWindowTitle(windowTitle);
  }, [windowTitle]);
  // Rename Drawing from the command line, a script or a palette binds the tab that is active when it opens,
  // like the File menu and the tab menu (gns-gem-gendan-01).
  useEffect(() => {
    if (dialog === 'renameDrawing' && renameTabId === null) setRenameTabId(currentTab.tabId);
    else if (dialog !== 'renameDrawing' && renameTabId !== null) setRenameTabId(null);
  }, [dialog, renameTabId, currentTab.tabId]);
  useEffect(() => {
    if (dialog === 'aiToLaser' && aiLaserTabId === null) setAiLaserTabId(currentTab.tabId);
    else if (dialog !== 'aiToLaser' && !aiLaserParked && aiLaserTabId !== null) {
      setAiLaserTabId(null);
      setAiLaserNotice(null);
      setAiLaserLoadDrawing(false);
    }
  }, [dialog, aiLaserParked, aiLaserTabId, currentTab.tabId]);
  useEffect(() => {
    if (dialog === 'engrave' && engraveTabId === null) setEngraveTabId(currentTab.tabId);
    else if (dialog !== 'engrave' && !engraveParked && engraveTabId !== null) setEngraveTabId(null);
  }, [dialog, engraveParked, engraveTabId, currentTab.tabId]);
  // Only a completed Studio-initiated DOGBONE returns to this job. Esc, switching
  // tabs or starting a different command must not reopen an old job.
  const dogboneReturn = useRef<{ tab: string; scope: CamStudioScope; ids: Set<string> } | null>(null);
  const [camResume, setCamResume] = useState<CamStudioScope>();
  useEffect(() => {
    if ((activeCommand?.name !== 'DOGBONE' && !activeCommand?.pendingText?.startsWith('DOGBONE|')) ||
        dogboneReturn.current?.tab !== currentTab.tabId) dogboneReturn.current = null;
    if (dialog !== 'camStudio') setCamResume(undefined);
  }, [activeCommand, currentTab.tabId, dialog]);
  const currentTabIdRef = useRef(currentTab.tabId);
  currentTabIdRef.current = currentTab.tabId;
  const doc = currentTab.doc;
  // Number fields, the field at the cursor and previews read 6-3/4 in the units of the drawing on screen.
  useLayoutEffect(() => {
    setActiveInputUnits(doc.settings.units);
  }, [doc.settings.units]);
  // Live drawing for async handlers (a file can finish loading after the user switched space or edited).
  const liveDocRef = useRef(doc);
  liveDocRef.current = doc;
  // GRADIENT running while the Hatch & Gradient dialog changes colours/style: keep its prompt in step.
  useEffect(() => {
    if (activeCommand?.name !== 'GRADIENT') return;
    const next = refreshGradientState(activeCommand, doc);
    if (next !== activeCommand) setActiveCommand(next);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTab.tabId, doc.settings.gradientStyle, doc.settings.gradientColor1, doc.settings.gradientColor2]);
  const selectedIds = currentTab.selectedIds;
  const scriptingEnabled = isFeatureEnabled('automation_scripting', showPreviewFeatures);
  const effectiveAliases = useMemo(
    () => mergeAliases(scriptingEnabled ? userAliases : undefined, doc.customAliases),
    [scriptingEnabled, userAliases, doc.customAliases],
  );

  const getTabMutationBlockReason = useCallback((tab: DocTabState): string | null => {
    if (getAppUpdateState().status === 'installing') {
      return 'Desk2D update is currently installing — drawing edits are paused.';
    }
    if (tab.beditSession) {
      return `Block Editor (BEDIT: ${tab.beditSession.blockName}) is active — save or close BEDIT before applying AI edits.`;
    }
    if (tab.doc.activeTraceId) {
      return 'TRACE mode is active — exit Trace before applying AI edits to the base drawing.';
    }
    if (tab.doc.activeSpace !== 'model') {
      return 'Paper Space is active — switch to Model Space before applying AI edits.';
    }
    return null;
  }, []);

  const aiMutationBlockReason = getTabMutationBlockReason(currentTab);

  const getAgentTabSnapshot = useCallback(
    (tabId: string) => {
      const tab = tabsRef.current.find((t) => t.tabId === tabId);
      if (!tab) return null;
      // During BEDIT, NEVER expose the isolated block canvas as the main drawing document!
      const effectiveDoc = tab.beditSession ? tab.beditSession.savedDoc : tab.doc;
      return {
        doc: effectiveDoc,
        editRevision: tab.editRevision,
        selectedIds: tab.beditSession ? EMPTY_ID_SET : tab.selectedIds,
        mutationBlockReason: getTabMutationBlockReason(tab),
        activeCommitIds: getActiveAgentCommitIds(effectiveDoc),
      };
    },
    [getTabMutationBlockReason],
  );

  const getVisibleWorldBBox = useCallback((targetDoc: CadDocument) => {
    const canvas = canvasRef.current;
    const cw = canvas?.clientWidth || 0;
    const ch = canvas?.clientHeight || 0;
    if (cw <= 0 || ch <= 0 || !targetDoc.camera || targetDoc.camera.zoom <= 0) return null;
    const tl = screenToWorld({ x: 0, y: 0 }, targetDoc.camera, cw, ch);
    const br = screenToWorld({ x: cw, y: ch }, targetDoc.camera, cw, ch);
    return {
      minX: Math.min(tl.x, br.x),
      minY: Math.min(tl.y, br.y),
      maxX: Math.max(tl.x, br.x),
      maxY: Math.max(tl.y, br.y),
    };
  }, []);

  const followLogs = useCallback(() => {
    setHistory((prev) => requestFollow(prev));
  }, []);
  const writeLogs = useCallback((lines: string[], opening: boolean, origin: LogOrigin = 'user') => {
    const batch = logSource.group(lines);
    setHistory((prev) => commitHistory(prev, batch, { opening, origin }));
    return batch;
  }, [logSource]);
  const appendLogs = useCallback((lines?: string[]) => {
    if (!lines || lines.length === 0) return;
    writeLogs(lines, false, 'user');
  }, [writeLogs]);
  const appendPassiveLogs = useCallback((lines?: string[]) => {
    if (!lines || lines.length === 0) return;
    writeLogs(lines, false, 'passive');
  }, [writeLogs]);
  // fortryd-graense: the first time a drawing's Undo history drops its oldest step, one quiet line in the command
  // window says so (nothing covers the drawing). Undo with nothing left then explains why (nothingToUndoLine).
  // Keyed by tab id (and its block editor session); the value is how many steps the history kept.
  const undoTrimmedTabsRef = useRef(new Map<string, number>());
  useEffect(() => {
    const told = undoTrimmedTabsRef.current;
    const lines: string[] = [];
    for (const t of tabs) {
      for (const [key, stack] of [[t.tabId, t.undoStack], [`${t.tabId}:bedit`, t.beditSession?.undoStack]] as const) {
        if (!stack || !isTrimmedUndoStack(stack)) continue;
        if (!told.has(key)) lines.push(undoTrimmedLine(stack.length));
        told.set(key, stack.length);
      }
    }
    if (lines.length) appendPassiveLogs(lines);
  }, [tabs, appendPassiveLogs]);
  /** The line for Undo with an empty history: explains it when this drawing's oldest steps were dropped. */
  const nothingToUndoLine = useCallback((): string => {
    const tab = currentTabRef.current;
    const kept = tab ? undoTrimmedTabsRef.current.get(tab.beditSession ? `${tab.tabId}:bedit` : tab.tabId) : undefined;
    return kept ? undoExhaustedLine(kept) : 'Nothing to undo.';
  }, []);
  // Turning Scripts & Macros on mid-session loads the startup LISP files into the open drawings
  // (makeFreshTab only does it for drawings opened while the group was already on).
  const prevScriptingEnabled = useRef(scriptingEnabled);
  useEffect(() => {
    const was = prevScriptingEnabled.current;
    prevScriptingEnabled.current = scriptingEnabled;
    // Turning the group off mid-session closes the console (typed commands like JSRUN still open it on purpose).
    if (was && !scriptingEnabled && scriptConsole.open) closeScriptConsole(); // also restores a parked Layers panel
    if (!scriptingEnabled || was) return;
    const loaded = new Map<string, ReturnType<typeof loadStartupLisp>>();
    const errors: string[] = [];
    for (const t of tabs) {
      const startup = loadStartupLisp(t.doc);
      loaded.set(t.tabId, startup);
      for (const e of startup.errors) if (!errors.includes(e)) errors.push(e);
    }
    setTabs((prev) =>
      prev.map((t) => {
        const startup = loaded.get(t.tabId);
        // Also files with only helper (defun …) functions and no c: commands.
        if (!startup || (Object.keys(startup.commands).length === 0 && startup.env.size === 0)) return t;
        const env = new Map(startup.env);
        t.lispEnv.forEach((v, k) => env.set(k, v)); // what the user defined in this session wins
        return { ...t, lispCommands: { ...startup.commands, ...t.lispCommands }, lispEnv: env };
      }),
    );
    if (errors.length) {
      appendLogs(errors.map((e) => `Startup LISP not loaded — ${e}. Fix it in Scripts & Macros (Tools → LISP) or untick "Load in every drawing".`));
    }
  }, [scriptingEnabled, tabs, appendLogs, scriptConsole.open, closeScriptConsole]);

  useEffect(() => {
    if (pendingStartupLispErrors.length === 0) return;
    const lines = pendingStartupLispErrors.splice(0).map((e) => `Startup LISP not loaded — ${e}. Fix it in Scripts & Macros (Tools → LISP) or untick "Load in every drawing".`);
    appendPassiveLogs(lines);
  }, [currentTab.tabId, appendPassiveLogs]);

  // Narrow screens: the Script Console overlays the canvas, so a command-line LISP result steps it aside
  // (same as a run from the console itself). The code in the console is kept.
  const stepConsoleAsideForResult = useCallback(() => {
    if (!scriptConsole.open || typeof window === 'undefined' || window.innerWidth > 720) return;
    closeScriptConsole(true);
    appendLogs(['Script console closed to show the result — your code is kept (Tools → LISP / Run Script / JS Macro).']);
  }, [scriptConsole.open, closeScriptConsole, appendLogs]);

  const clearLogs = useCallback(() => {
    setHistory((prev) => clearHistory(prev));
  }, []);

  const handleApplyAgentDocument = useCallback(
    (req: ApplyAgentDocumentRequest & { undoTurn?: object }): ApplyAgentDocumentResult => {
      const liveTab = tabsRef.current.find((t) => t.tabId === req.tabId);
      if (!liveTab) {
        return { applied: false, reason: 'Original drawing tab was closed.' };
      }
      const modeBlock = getTabMutationBlockReason(liveTab);
      if (modeBlock) {
        return { applied: false, reason: modeBlock };
      }
      // Enforce base-revision check for BOTH built-in AI turns AND Live Bridge updates!
      if (req.baseRevision !== null && liveTab.editRevision !== req.baseRevision) {
        return {
          applied: false,
          reason:
            req.source === 'bridge'
              ? 'Local drawing has unsynced manual edits — skipped stale MCP update to protect your work. Click Push to MCP or Pull to resolve.'
              : 'Drawing changed while AI was running (concurrent edit detected). Your manual edits were preserved.',
        };
      }

      // Fit the first API drawing on the active blank sheet only. Leave existing
      // views, user navigation during the request and other tabs untouched.
      const fitFirstPart = ENABLE_AI && req.source === 'ai' && req.commitId && !req.undoTurn &&
        req.tabId === activeTabIdRef.current && liveTab.doc.entities.length === 0 &&
        req.nextDoc.entities.length > 0 && liveTab.doc.camera === req.baseDoc?.camera &&
        isBBoxValid(documentBBox(req.nextDoc));
      const firstPartCamera = fitFirstPart
        ? fitCameraForDoc(req.nextDoc, canvasRef.current?.clientWidth || 900, canvasRef.current?.clientHeight || 600)
        : undefined;
      const buildCommittedAgentTab = (tab: DocTabState): DocTabState => {
        // Preserve live non-geometry user state (camera, drafting settings, tiledVports, and untouched layer/views/layouts)!
        const agentChangedUnits = req.baseDoc
          ? req.nextDoc.settings.units !== req.baseDoc.settings.units
          : req.nextDoc.settings.units !== tab.doc.settings.units;
        const mergedSettings = agentChangedUnits
          ? { ...tab.doc.settings, units: req.nextDoc.settings.units }
          : tab.doc.settings;

        const agentChangedLayer = req.adoptRemoteLayer
          ? true
          : req.baseDoc
            ? req.nextDoc.currentLayer !== req.baseDoc.currentLayer
            : false;
        const liveLayerStillExists = req.nextDoc.layers.some((l) => l.name === tab.doc.currentLayer);
        const mergedCurrentLayer =
          !agentChangedLayer && liveLayerStillExists ? tab.doc.currentLayer : req.nextDoc.currentLayer;

        const preserveNamedViews =
          Boolean(req.baseDoc) &&
          JSON.stringify(req.nextDoc.namedViews) === JSON.stringify(req.baseDoc!.namedViews);
        const preserveLayouts =
          Boolean(req.baseDoc) &&
          JSON.stringify(req.nextDoc.layouts) === JSON.stringify(req.baseDoc!.layouts);

        // Reuse unchanged sub-tree references so view-flag-only AI commits (e.g. layer visible/frozen)
        // do NOT look like geometry edits to `applyUndoOnTab`'s `preserveViewFlags` heuristic!
        const entitiesUnchanged = JSON.stringify(req.nextDoc.entities) === JSON.stringify(tab.doc.entities);
        const blocksUnchanged = JSON.stringify(req.nextDoc.blocks) === JSON.stringify(tab.doc.blocks);
        const tracesUnchanged = JSON.stringify(req.nextDoc.traces ?? null) === JSON.stringify(tab.doc.traces ?? null);
        const constraintsUnchanged =
          JSON.stringify(req.nextDoc.constraints ?? null) === JSON.stringify(tab.doc.constraints ?? null);
        const layoutsIdentical =
          preserveLayouts || JSON.stringify(req.nextDoc.layouts) === JSON.stringify(tab.doc.layouts);

        const changedUnits = mergedSettings.units !== tab.doc.settings.units;
        const changedLayerViewFlags = layersViewFlagsDiffer(tab.doc.layers, req.nextDoc.layers);
        const prior = getAgentCommitMeta(tab.doc);
        const continuing = ENABLE_MCP && req.undoTurn !== undefined && prior?.turn === req.undoTurn &&
          prior.revision === tab.editRevision && tab.undoStack.length > 0;
        const meta: AgentCommitMeta = {
          changedUnits: changedUnits || (continuing && prior.changedUnits),
          changedLayerViewFlags: changedLayerViewFlags || (continuing && prior.changedLayerViewFlags),
          ...(ENABLE_MCP && req.undoTurn ? { turn: req.undoTurn, revision: tab.editRevision + 1 } : {}),
        };
        const prevCommits = getActiveAgentCommitIds(tab.doc);
        const nextCommits =
          req.source === 'ai' && req.commitId ? [...prevCommits, req.commitId] : prevCommits;

        let nextDoc: TrackedCadDocument = {
          ...req.nextDoc,
          entities: entitiesUnchanged ? tab.doc.entities : req.nextDoc.entities,
          blocks: blocksUnchanged ? tab.doc.blocks : req.nextDoc.blocks,
          ...(tracesUnchanged ? { traces: tab.doc.traces } : {}),
          ...(constraintsUnchanged ? { constraints: tab.doc.constraints } : {}),
          camera: firstPartCamera ?? tab.doc.camera,
          tiledVports: tab.doc.tiledVports,
          settings: mergedSettings,
          currentLayer: mergedCurrentLayer,
          activeSpace: tab.doc.activeSpace,
          activeTraceId: tab.doc.activeTraceId,
          ...(preserveNamedViews ? { namedViews: tab.doc.namedViews } : {}),
          ...(layoutsIdentical ? { layouts: tab.doc.layouts } : {}),
          [AGENT_COMMITS_SYM]: nextCommits,
          [AGENT_COMMIT_META_SYM]: meta,
        };

        if (!entitiesUnchanged) {
          const repaired = syncIsoLinks(tab.doc, repairDimensionVertexRefs(tab.doc, nextDoc)).doc;
          const synced = syncDocumentTables(syncAssociativeHatches(syncAssociativeDimensions(repaired, tab.doc), tab.doc));
          nextDoc = {
            ...synced,
            [AGENT_COMMITS_SYM]: nextCommits,
            [AGENT_COMMIT_META_SYM]: meta,
          };
        }

        const pushed = continuing ? tab : pushUndoToStack(
          tab.undoStack,
          tab.doc,
          tab.undoControl,
          tab.undoGroupStarts,
          tab.undoMarks,
        );
        if (!continuing && tab.undoControl !== 'NONE') nameUndoStep(tab.doc, 'AI Chat');
        const nextEntityIds = new Set(nextDoc.entities.map((e) => e.id));
        const prunedSelected = new Set(Array.from(tab.selectedIds).filter((id) => nextEntityIds.has(id)));
        return {
          ...tab,
          doc: nextDoc,
          undoStack: pushed.undoStack,
          undoGroupStarts: pushed.undoGroupStarts,
          undoMarks: pushed.undoMarks,
          redoStack: tab.undoControl !== 'NONE' ? [] : tab.redoStack,
          selectedIds: prunedSelected,
          dirty: true,
          editRevision: tab.editRevision + 1,
        };
      };

      const committedLiveTab = buildCommittedAgentTab(liveTab);
      const committedRevision = committedLiveTab.editRevision;
      // Advance tabsRef synchronously with the COMPLETE merged tab so two commits in the same tick cannot race
      // and immediate post-commit UI context flushes see the exact merged units, layer, entities, and pruned selection!
      tabsRef.current = tabsRef.current.map((t) => (t.tabId === req.tabId ? committedLiveTab : t));

      setTabs((prev) =>
        prev.map((tab) => {
          if (tab.tabId !== req.tabId) return tab;
          if (tab.beditSession || tab.doc.activeTraceId || tab.doc.activeSpace !== 'model') return tab;
          if (req.baseRevision !== null && tab.editRevision !== req.baseRevision) return tab;
          return tab === liveTab ? committedLiveTab : buildCommittedAgentTab(tab);
        }),
      );
      appendPassiveLogs([req.logSummary]);
      return { applied: true, committedRevision };
    },
    [appendPassiveLogs, getTabMutationBlockReason],
  );

  // ── Local AI agent (MCP): a window started by an AI app through `desk2d --mcp` ────────────────────
  const [showAgentConnect, setShowAgentConnect] = useState(false);
  const aiEnabled = (ENABLE_AI || LOCAL_CHAT) && showPreviewFeatures;
  // Also handle changes to the Preview preference made in another window.
  useEffect(() => {
    if (!showPreviewFeatures) {
      setShowAiPanel(false);
      setLegacyChat(false);
      setShowAgentConnect(false);
    }
  }, [showPreviewFeatures]);
  const workerDisplay = useRef<Pick<DesktopMcpHostDeps, 'applyDocument' | 'onActivity'> | null>(null);
  const [agentStatus, setAgentStatus] = useState<AgentWindowStatus | null>(null);
  const activeTabIdRef = useRef(currentTab.tabId);
  activeTabIdRef.current = currentTab.tabId;
  // Tab operations that are defined further down; the agent bridge reaches them through this ref.
  const agentTabOpsRef = useRef<{
    closeTab: (idx: number) => void;
    reconcileAutosave: (tabs: ReadonlyArray<DocTabState>) => void;
  }>({ closeTab: () => undefined, reconcileAutosave: () => undefined });
  if (ENABLE_MCP) {
    const toAgentTabView = (tab: DocTabState): AgentTabView => ({
      tabId: tab.tabId,
      // During BEDIT the isolated block canvas is never the drawing the agent sees.
      doc: tab.beditSession ? tab.beditSession.savedDoc : tab.doc,
      editRevision: tab.editRevision,
      selectedIds: tab.beditSession ? EMPTY_ID_SET : tab.selectedIds,
      mutationBlockReason: getTabMutationBlockReason(tab),
      dirty: Boolean(tab.dirty || tab.beditSession?.dirty),
      fileName: tab.sourceFileName ?? formatDrawingFileName(tab.doc.name, defaultDrawingFormat),
      isActive: tab.tabId === activeTabIdRef.current,
    });
    const canvasSize = () => ({
      w: canvasRef.current?.clientWidth || 900,
      h: canvasRef.current?.clientHeight || 600,
    });
    agentWindowBridge.current = {
      guideCommand: async (name, mode, current) => {
        const { showCommandGuide } = await import('./components/AgentGuide');
        return showCommandGuide(name, mode, current, cliInputRef.current, () => !!activeCommandRef.current, uiLang);
      },
      startCommand: async (name, stillCurrent) => {
        const accepted = await getTauriInvoke()?.('local_confirm', { name });
        if (!accepted || !stillCurrent() || !runCommandByNameRef.current) throw new Error('Command declined or drawing changed.');
        runCommandByNameRef.current(name);
      },
      getActiveTab: () => {
        const tab = tabsRef.current.find((t) => t.tabId === activeTabIdRef.current) ?? tabsRef.current[0];
        return tab ? toAgentTabView(tab) : null;
      },
      getTab: (tabId) => {
        const tab = tabsRef.current.find((t) => t.tabId === tabId);
        return tab ? toAgentTabView(tab) : null;
      },
      activateTab: (tabId) => {
        const idx = tabsRef.current.findIndex((t) => t.tabId === tabId);
        if (idx < 0) return;
        activeTabIdRef.current = tabId;
        setActiveTabIdx(idx);
      },
      applyDocument: (req) => {
        const res = handleApplyAgentDocument({ ...req, source: 'ai' });
        if (!res.applied) return res;
        // Bring the result into view when the agent drew outside what the window shows.
        const tab = tabsRef.current.find((t) => t.tabId === req.tabId);
        if (tab) {
          const bb = documentBBox(tab.doc);
          const visible = getVisibleWorldBBox(tab.doc);
          const outside =
            isBBoxValid(bb) &&
            (!visible || bb.minX < visible.minX || bb.maxX > visible.maxX || bb.minY < visible.minY || bb.maxY > visible.maxY);
          // On an empty tab even a fully visible first part can occupy only a few pixels.
          const firstPart = req.baseDoc.entities.length === 0 && tab.doc.entities.length > 0 && isBBoxValid(bb);
          const focus = req.followIds?.size
            ? { ...tab.doc, entities: tab.doc.entities.filter(e => req.followIds!.has(e.id)) } : null;
          const follow = focus && isBBoxValid(documentBBox(focus)) ? focus : null;
          if (outside || firstPart || follow) {
            const { w, h } = canvasSize();
            const camera = fitCameraForDoc(follow ?? tab.doc, w, h);
            const withCamera = (t: DocTabState): DocTabState =>
              t.tabId === req.tabId ? { ...t, doc: { ...t.doc, camera } } : t;
            tabsRef.current = tabsRef.current.map(withCamera);
            setTabs((prev) => prev.map(withCamera));
          }
        }
        return res;
      },
      openTab: (newDoc, fileName) => {
        const { w, h } = canvasSize();
        // An untouched empty start drawing is replaced, exactly like opening a file into a new window.
        const replacesStart = (list: DocTabState[]): boolean => {
          const only = list.length === 1 ? list[0] : null;
          return Boolean(only && !only.dirty && only.editRevision === 0 && only.doc.entities.length === 0 && !only.beditSession);
        };
        // An unnamed agent drawing is named like "+ New" names a tab: in the user's language, first free number.
        const localName = agentDrawingTabName(newDoc.name, fileName,
          replacesStart(tabsRef.current) ? [] : tabsRef.current.map((t) => t.doc.name), uiLang);
        const named = localName ? { ...newDoc, name: localName } : newDoc;
        const fitted = named.entities.length > 0 ? { ...named, camera: fitCameraForDoc(named, w, h) } : named;
        const fresh = makeFreshTab(fitted, fileName ?? formatDrawingFileName(fitted.name, defaultDrawingFormat));
        const place = (list: DocTabState[]): DocTabState[] => (replacesStart(list) ? [fresh] : [...list, fresh]);
        tabsRef.current = place(tabsRef.current);
        activeTabIdRef.current = fresh.tabId;
        setTabs((prev) => {
          const next = place(prev);
          setActiveTabIdx(next.length - 1);
          return next;
        });
        clearAllCommands();
        return { tabId: fresh.tabId, editRevision: fresh.editRevision };
      },
      markTabSaved: (tabId, fileName) => {
        // The agent wrote this drawing to disk: it is no longer unsaved work (and needs no crash-recovery copy).
        if (!tabsRef.current.some((t) => t.tabId === tabId && !t.beditSession)) return;
        // The window never sees the bytes the agent wrote, so the same name no longer counts as the same file.
        const nextTabs = tabsRef.current.map((t) => (t.tabId === tabId ? { ...t, dirty: false, sourceFileName: fileName, openedContentHash: undefined, newDrawing: undefined } : t));
        tabsRef.current = nextTabs;
        setTabs(nextTabs);
        agentTabOpsRef.current.reconcileAutosave(nextTabs);
      },
      prepareAgentWindow: () => {
        // An agent window starts on an empty drawing, not on the sample the app normally opens with.
        const only = tabsRef.current.length === 1 ? tabsRef.current[0] : null;
        if (!only || only.dirty || only.editRevision !== 0 || only.beditSession) return;
        const blank = createBlankDocument(untitledTabName([], uiLang), 'mm');
        const fresh = makeNewDrawingTab(blank, formatDrawingFileName(blank.name, defaultDrawingFormat));
        tabsRef.current = [fresh];
        activeTabIdRef.current = fresh.tabId;
        setTabs([fresh]);
        setActiveTabIdx(0);
        appendPassiveLogs(['AI agent ▸ Connected. This window shows what your AI app does in Desk2D — you can keep working in it.']);
      },
      closeTab: (tabId) => {
        const idx = tabsRef.current.findIndex((t) => t.tabId === tabId);
        if (idx < 0) return false;
        const remaining = tabsRef.current.filter((t) => t.tabId !== tabId);
        agentTabOpsRef.current.closeTab(idx);
        // The agent closed it on purpose: no crash-recovery copy of that tab may stay behind
        // (a silent agent window ends without the normal window-close clean-up).
        agentTabOpsRef.current.reconcileAutosave(remaining);
        return true;
      },
      showBatchPreview: (previewDoc, fileName, reuseTabId, activate) => {
        const { w, h } = canvasSize();
        const fitted = previewDoc.entities.length > 0 ? { ...previewDoc, camera: fitCameraForDoc(previewDoc, w, h) } : previewDoc;
        const fresh = makeFreshTab(fitted, `AI batch · ${fileName}`);
        // Only an earlier preview nobody worked in is replaced; anything the user touched keeps its tab.
        const list = tabsRef.current;
        const idx = reuseTabId ? list.findIndex((t) => t.tabId === reuseTabId && !t.dirty && t.editRevision === 0 && !t.beditSession) : -1;
        const tab: DocTabState = idx >= 0 ? { ...fresh, tabId: list[idx].tabId } : fresh;
        const next = idx >= 0 ? list.map((t, i) => (i === idx ? tab : t)) : [...list, tab];
        tabsRef.current = next;
        setTabs(next);
        // In the background when the user is working in another tab: they stay where they are.
        if (activate) {
          activeTabIdRef.current = tab.tabId;
          setActiveTabIdx(idx >= 0 ? idx : next.length - 1);
          clearAllCommands();
        }
        return tab.tabId;
      },
      getVisibleBBox: getVisibleWorldBBox,
      log: appendPassiveLogs,
      onStatus: setAgentStatus,
    };
  }
  useEffect(() => {
    if (!ENABLE_MCP || agentWindowBridge.started) return;
    const invoke = getTauriInvoke();
    if (!invoke) return;
    agentWindowBridge.started = true;
    void (async () => {
      try {
        const info = (await invoke('mcp_host_info')) as { worker?: boolean; supported?: boolean; silent?: boolean; readOnly?: boolean } | null;
        if (!info?.worker || !info.supported) return;
        const { startDesktopMcpHost } = await import('./libs/agent/desktopMcpHost');
        const bridge = () => {
          if (!agentWindowBridge.current) throw new Error('Desk2D is still starting.');
          return agentWindowBridge.current;
        };
        bridge().prepareAgentWindow();
        let visible = info.silent !== true;
        startDesktopMcpHost({
          invoke,
          appVersion: APP_VERSION,
          windowVisible: info.silent !== true,
          readOnly: info.readOnly === true,
          startCommand: (name, current) => bridge().startCommand!(name, current),
          guideCommand: (name, mode, current) => bridge().guideCommand!(name, mode, current),
          getActiveTab: () => bridge().getActiveTab(),
          getTab: (id) => bridge().getTab(id),
          activateTab: (id) => bridge().activateTab(id),
          onActivity: (event) => { if (visible) workerDisplay.current?.onActivity?.(event); },
          applyDocument: (req) => (visible && workerDisplay.current || bridge()).applyDocument(req),
          openTab: (d, name) => bridge().openTab(d, name),
          closeTab: (id) => bridge().closeTab(id),
          markTabSaved: (id, name) => bridge().markTabSaved(id, name),
          showBatchPreview: (d, name, reuse, activate) => bridge().showBatchPreview(d, name, reuse, activate),
          getVisibleBBox: (d) => bridge().getVisibleBBox(d),
          log: (lines) => bridge().log(lines),
          onStatus: (status) => {
            visible = status.windowVisible;
            bridge().onStatus(status);
          },
        });
      } catch {
        // Older desktop shell without the agent commands: this stays a normal Desk2D window.
      }
    })();
  }, []);

  // Index-based handlers (scroll, mutate, Save As, rename and duplicate) also depend on
  // liveTabIdsKey. Closing the last tab can reuse index 0 for a blank drawing. Reusing the
  // old callbacks would retain the render that created them and its closed drawings.
  // Auto-scroll newly opened / active drawing tab into view (including after window resizes!)
  useEffect(() => {
    const scrollActive = () => {
      activeTabElRef.current?.scrollIntoView({ behavior: 'auto', inline: 'nearest', block: 'nearest' });
    };
    scrollActive();
    window.addEventListener('resize', scrollActive);
    return () => window.removeEventListener('resize', scrollActive);
  }, [safeIdx, liveTabIdsKey]);

  const [swUpdate, setSwUpdate] = useState<SwUpdateState>({ updateAvailable: false, dismissed: false });
  useEffect(() => subscribeSwUpdate(setSwUpdate), []);

  const [appUpdate, setAppUpdate] = useState<AppUpdateState>(() => getAppUpdateState());
  const flushAutosaveBeforeUpdateRef = useRef<() => Promise<void>>(() => Promise.resolve());
  useEffect(() => {
    initAppUpdater({
      currentVersion: APP_VERSION,
      onBeforeInstallFlush: () => flushAutosaveBeforeUpdateRef.current(),
    });
    return subscribeAppUpdate(setAppUpdate);
  }, []);
  useEffect(() => {
    syncSwUpdateToAppUpdater(swUpdate);
  }, [swUpdate]);

  // Permanent capture-phase input & file-drop freeze registered via useLayoutEffect (BEFORE child
  // useEffect listeners such as CadCanvas's window keydown handler) so stopImmediatePropagation()
  // blocks all keyboard, paste, and drag/drop mutations during the update install handoff.
  const installingShieldRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const blockDuringInstall = (e: Event) => {
      if (getAppUpdateState().status !== 'installing') return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener('keydown', blockDuringInstall, true);
    window.addEventListener('keypress', blockDuringInstall, true);
    window.addEventListener('keyup', blockDuringInstall, true);
    window.addEventListener('paste', blockDuringInstall, true);
    window.addEventListener('dragover', blockDuringInstall, true);
    window.addEventListener('drop', blockDuringInstall, true);
    return () => {
      window.removeEventListener('keydown', blockDuringInstall, true);
      window.removeEventListener('keypress', blockDuringInstall, true);
      window.removeEventListener('keyup', blockDuringInstall, true);
      window.removeEventListener('paste', blockDuringInstall, true);
      window.removeEventListener('dragover', blockDuringInstall, true);
      window.removeEventListener('drop', blockDuringInstall, true);
    };
  }, []);
  useEffect(() => {
    if (appUpdate.status === 'installing') {
      installingShieldRef.current?.focus();
    }
  }, [appUpdate.status]);

  const handleUpdateAppUpdateMode = useCallback((mode: AppUpdateMode) => {
    setAppUpdateMode(mode);
  }, []);

  const handleUpdateTelemetryConsent = useCallback((enabled: boolean) => {
    const saved = setAppUpdateTelemetryConsent(enabled);
    setUpdateTelemetryConsent(saved);
  }, []);

  const handleUpdateUsageCounterEnabled = useCallback((enabled: boolean) => {
    const saved = setAppUsageCounterEnabled(enabled);
    setUsageCounterEnabled(saved);
  }, []);

  // Discreet web-only Desktop App nudge (never on startup, never in Tauri/mobile/tests)
  const desktopNudgeRef = useRef<DesktopNudgeController | null>(null);
  if (desktopNudgeRef.current === null) {
    desktopNudgeRef.current = new DesktopNudgeController({ testHooksEnabled: TEST_HOOKS_ENABLED });
  }
  const [desktopNudgeVisible, setDesktopNudgeVisible] = useState(false);
  /**
   * Floating cards wait in line behind what needs an answer first (toast-over-gembanner-01): a save notice that
   * asks whether the download finished, an error report offer, import progress, files that did not open, the
   * recovery card and confirmations. Set at render, below, where those states are known.
   */
  const floatingQueueBusyRef = useRef(false);
  /** The suggestion was let through the queue once; after that, a new notice only moves it, never hides it. */
  const [desktopNudgeShown, setDesktopNudgeShown] = useState(false);

  const notifyDesktopNudgeSaveOrExport = useCallback(() => {
    if (desktopNudgeRef.current?.recordSaveOrExport()) {
      setDesktopNudgeVisible(true);
    }
  }, []);

  const handleDismissDesktopNudge = useCallback(() => {
    desktopNudgeRef.current?.dismiss();
    setDesktopNudgeVisible(false);
  }, []);

  // Voluntary result feedback after a PDF export (F-020). Rare, non-blocking, never during a dialog or error help.
  const [resultFeedbackPendingAt, setResultFeedbackPendingAt] = useState<number | null>(null);
  const [resultFeedbackVisible, setResultFeedbackVisible] = useState(false);
  useEffect(
    () =>
      onResultFeedbackTask((_task, outcome) => {
        if (recordResultFeedbackTask(outcome)) setResultFeedbackPendingAt((prev) => prev ?? Date.now());
      }),
    [],
  );
  const handleCloseResultFeedback = useCallback((reason: ResultFeedbackCloseReason) => {
    if (reason === 'never') disableResultFeedback();
    else if (reason === 'sent') markResultFeedbackAnswered();
    setResultFeedbackVisible(false);
  }, []);
  useEffect(() => {
    if (resultFeedbackPendingAt === null || resultFeedbackVisible) return;
    // Show a short moment after the export, and only when nothing else needs the user: no open dialog,
    // confirmation or error help, and not together with the desktop-app suggestion.
    const tryShow = () => {
      if (Date.now() - resultFeedbackPendingAt > RESULT_FEEDBACK_PENDING_TTL_MS) {
        setResultFeedbackPendingAt(null);
        return;
      }
      const busy =
        dialog !== null ||
        desktopNudgeVisible ||
        floatingQueueBusyRef.current ||
        (typeof document !== 'undefined' &&
          !!document.querySelector('dialog[open], [aria-modal="true"], [role="alertdialog"]'));
      if (busy) return;
      markResultFeedbackShown();
      setResultFeedbackPendingAt(null);
      setResultFeedbackVisible(true);
    };
    const first = window.setTimeout(tryShow, 1500);
    const poll = window.setInterval(tryShow, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(poll);
    };
  }, [resultFeedbackPendingAt, resultFeedbackVisible, dialog, desktopNudgeVisible]);

  useEffect(() => {
    const ctrl = desktopNudgeRef.current;
    if (!ctrl || !ctrl.canTriggerNow()) return;
    let lastTick = Date.now();
    const tick = () => {
      const now = Date.now();
      const delta = Math.max(0, Math.min(now - lastTick, 60_000));
      lastTick = now;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (ctrl.recordActiveTime(delta)) {
        setDesktopNudgeVisible(true);
      }
    };
    const onVisibilityChange = () => {
      lastTick = Date.now();
    };
    const timer = window.setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [desktopNudgeVisible]);

  const usageEntitySizeBucket = classifyEntitySizeBucket(doc.entities.length);
  useEffect(() => {
    progressPreview(showPreviewFeatures);
    recordUsageContextSnapshot({
      preview: showPreviewFeatures,
      theme,
      units: doc.settings.units,
      entityCount: doc.entities.length,
    });
  }, [showPreviewFeatures, theme, doc.settings.units, usageEntitySizeBucket, usageCounterEnabled]);

  const handleCheckAppUpdates = useCallback(() => {
    void checkForAppUpdates({ manual: true });
  }, []);

  const handleApplyAppUpdate = useCallback((options?: ApplyAppUpdateOptions) => {
    void applyAppUpdate(options).finally(() => {
      setUpdateTelemetryConsent(getAppUpdateState().telemetryConsent);
    });
  }, []);

  const handleSkipAppUpdate = useCallback(() => {
    skipAvailableAppUpdate();
  }, []);

  // User-confirmed error reporting: an unexpected error only *offers* a report (throttled, session-scoped);
  // nothing leaves the machine unless the user reviews it in the Feedback dialog and clicks Send.
  const errorReportGateRef = useRef(createErrorReportPromptGate());
  const [errorReportOffer, setErrorReportOffer] = useState<DiagnosticErrorEntry | null>(null);
  const [feedbackPrefill, setFeedbackPrefill] = useState('');
  useEffect(
    () =>
      subscribeDiagnosticErrors((entry) => {
        if (!errorReportGateRef.current.offer(entry)) return;
        // Errors can be recorded mid-render/commit — defer the state update to a clean task.
        window.setTimeout(() => setErrorReportOffer(entry), 0);
      }),
    [],
  );

  // Warn on browser unload when any drawing (or active BEDIT session) has unsaved edits, or a long script is running
  // (its result is not in the drawing yet, so closing would lose it: same question as for unsaved work).
  const [scriptRunActive, setScriptRunActive] = useState(false);
  const scriptRunActiveRef = useRef(false);
  scriptRunActiveRef.current = scriptRunActive;
  useEffect(() => {
    const anyDirty = tabs.some((t) => t.dirty || Boolean(t.beditSession?.dirty)) || scriptRunActive;
    const anyUnsavedForWindowClose = anyDirty || tabs.some((t) => Boolean(t.beditSession));
    const anyUserDrawingOpen = tabs.some(t => {
      const blankStart = t.tabId === initialTabId && t.newDrawing && !t.fromTemplate;
      return t.dirty || t.doc.entities.length > 0 || Boolean(t.sourceFileName && !blankStart) || Boolean(t.beditSession);
    });
    setSwUpdateSafetyContext({
      hasUnsavedWork: anyDirty,
      hasUserDrawingOpen: anyUserDrawingOpen,
    });
    setAppUpdateSafetyContext({
      hasUnsavedWork: anyDirty || (appUpdate.bundleKind === 'msix' && tabs.some(t => t.beditSession)),
      hasUserDrawingOpen: anyUserDrawingOpen,
    });
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      if (anyUnsavedForWindowClose) allowTauriCloseUnloadRef.current = false;
      void tauriInvoke('set_window_close_dirty', { dirty: anyUnsavedForWindowClose }).catch(() => {});
    }
    if (!anyDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (allowTauriCloseUnloadRef.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [tabs, appUpdate.bundleKind, scriptRunActive, initialTabId]);

  const mutateTab = useCallback(
    (updater: (tab: DocTabState) => DocTabState) => {
      if (getAppUpdateState().status === 'installing') return;
      setTabs((prev) => prev.map((t, i) => (i === safeIdx ? updater(t) : t)));
    },
    [safeIdx, liveTabIdsKey],
  );

  const openToolPanel = useCallback(
    (id: ToolPanelId, tab?: string) => {
      recordUsageWorkflowOpen(id as UsageWorkflowId);
      setDialog((current) => (current === 'parameters' || current === 'constraints' ? current : null));
      setDialogTab(undefined);
      if (typeof window !== 'undefined' && window.innerWidth <= 1600) {
        // Share the single 290px right dock slot so canvas width stays identical (0px jump) on 1280px–1440px
        const dockBefore = rightDockBeforeToolRef.current;
        setShowLayersPanel((wasLayers) => {
          if (wasLayers) dockBefore.layers = true;
          return false;
        });
        setSymbolPaletteOpen((wasSym) => {
          if (wasSym) dockBefore.symbols = true;
          return false;
        });
        if (layersHiddenForAiRef.current) {
          // Layers parked by the AI assistant stays parked for the Tool panel instead of returning beside it.
          layersHiddenForAiRef.current = false;
          rightDockBeforeToolRef.current.layers = true;
        }
        setShowAiPanel(false);
      } else if (id === 'styles' && layersTakesRightDock() && ['in', 'ft'].includes(liveDocRef.current.settings.units)) {
        // Keep the measured span in view while comparing styles, without moving the camera.
        const dockBefore = rightDockBeforeToolRef.current;
        setShowLayersPanel(wasLayers => {
          if (wasLayers) dockBefore.layers = true;
          return false;
        });
      }
      toolPanelSeqRef.current += 1;
      setToolPanel({ id, tab, openSeq: toolPanelSeqRef.current });
    },
    [],
  );

  const stopArrayPick = useCallback(() => {
    setActiveCommand((cmd) => cmd?.name === 'UX_PICK' && (cmd.mode === 'array-center' || cmd.mode === 'array-path') ? null : cmd);
  }, []);

  const closeToolPanel = useCallback(() => {
    stopArrayPick();
    setToolPanel(null);
    setUxOverlay((prev) => (prev?.flash ? { flash: prev.flash } : null));
    if (rightDockBeforeToolRef.current.symbols) {
      rightDockBeforeToolRef.current = { layers: false, symbols: false };
      setSymbolPaletteOpen(true);
    } else if (rightDockBeforeToolRef.current.layers) {
      rightDockBeforeToolRef.current = { layers: false, symbols: false };
      if (panelPinnedRef.current.layers) setShowLayersPanel(true);
    }
    requestAnimationFrame(() => {
      if (!document.activeElement || document.activeElement === document.body) {
        cliInputRef.current?.focus({ preventScroll: true });
      }
    });
  }, [stopArrayPick]);

  // Save As always knows the tab it saves (#176): this is the only place that opens it, and it takes the tab.
  // openModal cannot open it (see its type); command results go through openDialog below, which picks the active tab.
  const [saveAsTabId, setSaveAsTabId] = useState<string | null>(null);
  const saveAsOpenSeqRef = useRef(0);
  const saveAsPromptRef = useRef<{ seq: number; closing: boolean; resolve: (saved: boolean) => void } | null>(null);
  const saveAsInFlightSeqRef = useRef<number | null>(null);
  const [saveAsError, setSaveAsError] = useState<string | null>(null);
  const settleSaveAsPrompt = useCallback((seq: number | null, saved: boolean) => {
    const pending = saveAsPromptRef.current;
    if (!pending) return;
    if (seq !== null && pending.seq !== seq) return;
    saveAsPromptRef.current = null;
    pending.resolve(saved);
  }, []);
  const openSaveAsFor = useCallback((tabId: string) => {
    settleSaveAsPrompt(null, false);
    const seq = saveAsOpenSeqRef.current + 1;
    saveAsOpenSeqRef.current = seq;
    setSaveAsError(null);
    setSaveAsTabId(tabId);
    recordUsageWorkflowOpen('saveAs');
    setDialogTab(undefined);
    setDialog('saveAs');
    return seq;
  }, [settleSaveAsPrompt]);
  const requestSaveAs = useCallback((tabId: string, opts?: { closing?: boolean }): Promise<boolean> => {
    const seq = openSaveAsFor(tabId);
    return new Promise<boolean>((resolve) => {
      saveAsPromptRef.current = { seq, closing: Boolean(opts?.closing), resolve };
    });
  }, [openSaveAsFor]);
  useEffect(() => {
    const pending = saveAsPromptRef.current;
    if (dialog !== 'saveAs' && pending && saveAsInFlightSeqRef.current !== pending.seq) {
      settleSaveAsPrompt(pending.seq, false);
    }
  }, [dialog, settleSaveAsPrompt]);

  const openModal = useCallback(
    (dlg: ModalDialog, initialSubTab?: string) => {
      if (dlg === 'trace' && currentTab.beditSession) {
        clearCliHint();
        clearRibbonHighlight();
        appendLogs(['TRACE is not available inside Block Editor (BEDIT). Save or close the block first.']);
        return;
      }
      // Read the space when opening the dialog. Depending on each drawing's layouts recreates
      // Ribbon handlers whose previous render can keep an entire closed drawing alive.
      const { activeSpace, layouts } = liveDocRef.current;
      if (dlg === 'mtext' && activeSpace !== 'model' && !layouts?.some((l) => l.id === activeSpace)) {
        rejectModelCommandInPaperSpaceRef.current?.('MTEXT');
        return;
      }
      if (dlg === 'palettes') {
        if (activeSpace !== 'model' && !layouts?.some(l => l.id === activeSpace)) {
          clearCliHint();
          clearRibbonHighlight();
          appendLogs(['SYMBOLS: Switch to Model Space to place symbols.']);
          return;
        }
        recordUsageWorkflowOpen('palettes');
        setDialog((current) => current === 'parameters' || current === 'constraints' ? current : null);
        if (typeof window !== 'undefined' && window.innerWidth < WORKSPACE_WIDE_MIN_PX) {
          // Layers parked by a Tool panel or the AI assistant stays parked for the palette.
          if (rightDockBeforeToolRef.current.layers || layersHiddenForAiRef.current) {
            rightDockBeforeToolRef.current.layers = false;
            layersHiddenForAiRef.current = false;
            layersHiddenForSymbolsRef.current = true;
          }
          setToolPanel(null);
          setUxOverlay(null);
          setShowLayersPanel((was) => {
            if (was) layersHiddenForSymbolsRef.current = true;
            return false;
          });
          setShowAiPanel(false);
        }
        setSymbolPaletteOpen(true);
        return;
      }
      if (dlg === 'scripting') {
        recordUsageWorkflowOpen('scripting');
        openScriptConsole(initialSubTab === 'scr' || initialSubTab === 'js' ? initialSubTab : 'lisp');
        return;
      }
      if (dlg === 'styles') {
        if (initialSubTab === 'states' || initialSubTab === 'layerState') {
          recordUsageWorkflowOpen('styles');
          openLayersPanel();
          setLayerStatesExpanded(true);
          return;
        }
        if (initialSubTab !== 'ctb' && !initialSubTab?.startsWith('ctb:plot:')) {
          openToolPanel('styles', initialSubTab);
          return;
        }
        recordUsageWorkflowOpen('styles');
        setDialogTab(initialSubTab);
        setDialog(dlg);
        return;
      }
      if (isToolPanelId(dlg)) {
        openToolPanel(dlg, initialSubTab);
        return;
      }
      if (dlg) recordUsageWorkflowOpen(dlg);
      setDialogTab(initialSubTab);
      setDialog(dlg);
    },
    [currentTab.beditSession, appendLogs, openScriptConsole, openToolPanel, openLayersPanel],
  );
  /** Esc, or Enter alone, at a panel or dialog pick: the pick ends, the values stay, and a dialog comes back. */
  const endUxPick = useCallback(
    (pickMode: string | undefined) => {
      setActiveCommand(null);
      if (pickMode === 'block-base') openModal('block');
      else if (pickMode === 'mtext-point') openModal('mtext');
      else if (pickMode === 'plot-window') {
        const ret = plotWindowReturnRef.current;
        plotWindowReturnRef.current = null;
        if (ret && ret.returnSpace !== 'model') restorePlotSpaceRef.current?.(ret.returnSpace);
        openModal('plot', ret?.returnDialogTab);
        appendLogs(['PLOT WINDOW: Cancelled — returned to the PDF dialog with your settings kept.']);
      }
    },
    [openModal, appendLogs],
  );
  /** handleCanvasPoint, for a point typed at a panel or dialog pick (it is declared further down). */
  const canvasPointRef = useRef<((worldPt: Point2D, pickTol: number, pointMeta?: CommandPointMeta) => void) | null>(null);
  /** Opens any dialog a command, script, palette or Ribbon asks for. Save As goes to the tab the user works in. */
  const openDialog = useCallback((dlg: Exclude<ActiveDialog, null>, initialSubTab?: string) => {
    if (dlg === 'saveAs') openSaveAsFor(activeTabIdRef.current);
    else openModal(dlg, initialSubTab);
  }, [openSaveAsFor, openModal]);

  // The QuickCalc Ribbon buttons, the panel's ✕ and Esc share one state (toolPanel): a click opens QuickCalc,
  // the next click closes it, and the button is released whichever way it was closed.
  const quickCalcOpen = toolPanel?.id === 'calc';
  const toggleQuickCalc = useCallback(() => {
    if (quickCalcOpen) closeToolPanel();
    else openModal('calc');
  }, [quickCalcOpen, closeToolPanel, openModal]);

  const handleRibbonUpdateClick = useCallback(() => {
    void triggerRibbonAppUpdateAction({
      openUpdateDialog: () => openModal('update'),
    }).finally(() => {
      setUpdateTelemetryConsent(getAppUpdateState().telemetryConsent);
    });
  }, [openModal]);

  useEffect(() => {
    const onStoreClose = () => {
      const current = getAppUpdateState();
      if (current.updateSource !== 'store' || current.mode !== 'auto' || !current.installOnExitArmed) return;
      void applyAppUpdate({ storeOnClose: true }).then(result => {
        if (!result.ok) {
          openModal('update');
        } else if (result.action === 'noop') {
          allowTauriCloseUnloadRef.current = true;
          void getTauriInvoke()?.('confirm_window_close', { seq: 0 }).catch(() => {});
        }
      });
    };
    window.addEventListener('desk2d-store-close', onStoreClose);
    return () => window.removeEventListener('desk2d-store-close', onStoreClose);
  }, [openModal]);

  const openModalRef = useRef(openModal);
  openModalRef.current = openModal;

  useEffect(() => {
    const buildWindowTabList = (): UnsavedWindowTab[] => {
      const fmt = defaultDrawingFormatRef.current;
      return tabsRef.current.map((t, index) => ({
        tabId: t.tabId,
        index,
        docName: t.doc.name,
        displayFileName: t.sourceFileName ?? formatDrawingFileName(t.doc.name, fmt),
        entityCount: (t.beditSession ? t.beditSession.savedDoc : t.doc).entities.length,
        layoutCount: Math.max(1, (t.beditSession ? t.beditSession.savedDoc : t.doc).layouts?.length ?? 1),
        dirty: Boolean(t.dirty || t.beditSession?.dirty),
        beditBlockName: t.beditSession?.blockName ?? null,
        beditDirty: Boolean(t.beditSession?.dirty),
      }));
    };

    const controller = createWindowCloseController({
      invoke: (cmd, args) => {
        const inv = getTauriInvoke();
        return inv ? inv(cmd, args) : Promise.resolve(undefined);
      },
      getState: () => computeUnsavedCloseState(buildWindowTabList(), scriptRunActiveRef.current),
      flushRecoveryCopy: () => {
        writeAutosaveIfNewerRef.current(undefined, true);
      },
      clearRecoveryCopy: () => {
        discardedOnWindowCloseRef.current = true;
        return clearOwnRecoveryCopyRef.current(true);
      },
      openPrompt: (prompt) => {
        setWindowClosePrompt(prompt);
      },
      closePrompt: () => {
        setWindowClosePrompt(null);
      },
      focusPrompt: () => {
        setWindowClosePrompt((prev) => (prev ? { ...prev, focusNonce: prev.focusNonce + 1 } : prev));
      },
      saveBeforeClose: async () => {
        const lang = editLangRef.current;
        const before = tabsRef.current;
        const dirtyBeditTab = before.find((t) => Boolean(t.beditSession?.dirty));
        if (dirtyBeditTab?.beditSession) {
          const msg = trFmt(
            "Block Editor ({v0}) has unsaved edits. Save or close the block (BSAVE / BCLOSE) before saving and closing.",
            { v0: dirtyBeditTab.beditSession.blockName },
            lang,
          );
          setFileNotice(msg);
          appendLogs([msg]);
          return false;
        }
        const unsavedTargets = before.filter((t) => t.dirty || Boolean(t.beditSession));
        if (unsavedTargets.length === 0) {
          return !scriptRunActiveRef.current;
        }
        if (unsavedTargets.length === 1) {
          const target = unsavedTargets[0];
          if (!target.dirty && target.beditSession && !target.beditSession.dirty) {
            // Open Block Editor with no unsaved edits: close BEDIT cleanly so the window can close.
            const nextTabs = tabsRef.current.map((t) =>
              t.tabId === target.tabId && t.beditSession && !t.beditSession.dirty
                ? { ...t, doc: t.beditSession.savedDoc, beditSession: null }
                : t,
            );
            tabsRef.current = nextTabs;
            setTabs(nextTabs);
            return true;
          }
          const saveProject = saveProjectRef.current;
          if (!saveProject) return false;
          const saved = await saveProject(undefined, false, undefined, target, true, true);
          if (!saved) return false;
          if (target.beditSession && !target.beditSession.dirty) {
            const nextTabs = tabsRef.current.map((t) =>
              t.tabId === target.tabId && t.beditSession && !t.beditSession.dirty
                ? { ...t, doc: t.beditSession.savedDoc, beditSession: null }
                : t,
            );
            tabsRef.current = nextTabs;
            setTabs(nextTabs);
          }
          if (!canCloseSavedTabs(tabsRef.current, [target])) {
            setFileNotice(trBi("The tab changed. Review it before closing.", "Fanen er ændret. Kontrollér tegningen inden lukning.", lang));
            return false;
          }
          return true;
        }
        const saveAll = handleSaveAllRef.current;
        if (!saveAll) return false;
        const saved = await saveAll({ onlyDirty: true, closing: true });
        if (!saved) return false;
        const cleanBeditIds = new Set(
          tabsRef.current.filter((t) => t.beditSession && !t.beditSession.dirty).map((t) => t.tabId),
        );
        if (cleanBeditIds.size > 0) {
          const nextTabs = tabsRef.current.map((t) =>
            cleanBeditIds.has(t.tabId) && t.beditSession && !t.beditSession.dirty
              ? { ...t, doc: t.beditSession.savedDoc, beditSession: null }
              : t,
          );
          tabsRef.current = nextTabs;
          setTabs(nextTabs);
        }
        if (!canCloseSavedTabs(tabsRef.current, before, true)) {
          setFileNotice(trBi("Tabs changed while saving. Review them before closing.", "Fanerne blev ændret. Kontrollér dem inden lukning.", lang));
          return false;
        }
        return true;
      },
      canDiscardPrompt: (prompt) => discardMatchesQuestion(prompt.unsavedTabs, tabsRef.current),
      onTabsChangedWhileOpen: () => {
        const lang = editLangRef.current;
        const msg = trBi(
          "Tabs changed while this question was open. Nothing was closed.",
          "Fanerne blev ændret, mens spørgsmålet var åbent. Intet er lukket.",
          lang,
        );
        setFileNotice(msg);
        appendLogs([msg]);
      },
      tryStoreUpdateOnClose: async () => {
        const current = getAppUpdateState();
        if (
          current.updateSource !== 'store' ||
          current.mode !== 'auto' ||
          !current.installOnExitArmed ||
          current.status !== 'ready-to-restart'
        ) {
          return 'none';
        }
        setAppUpdateSafetyContext({ hasUnsavedWork: false, hasUserDrawingOpen: true });
        const result = await applyAppUpdate({ storeOnClose: true });
        if (result.ok && result.action === 'submitted') return 'submitted';
        if (result.ok && result.action === 'noop') return 'noop';
        return 'blocked';
      },
      onStoreUpdateBlocked: () => {
        openModalRef.current('update');
      },
      onAllowBrowserBeforeUnload: (allow) => {
        allowTauriCloseUnloadRef.current = allow;
      },
    });
    windowCloseControllerRef.current = controller;

    const onCloseRequested = (ev: Event) => {
      const detail = (ev as CustomEvent<{ seq?: number; focusOnly?: boolean }>).detail;
      const seq = typeof detail?.seq === 'number' ? detail.seq : 0;
      const focusOnly = Boolean(detail?.focusOnly);
      void controller.handleCloseRequested(seq, focusOnly);
    };
    window.addEventListener('desk2d:close-requested', onCloseRequested);
    return () => {
      window.removeEventListener('desk2d:close-requested', onCloseRequested);
      if (windowCloseControllerRef.current === controller) {
        windowCloseControllerRef.current = null;
      }
    };
  }, [appendLogs]);

  const commitSeqRef = useRef(0);
  // Edit warnings that are also shown on screen (wires removed with their symbol), in the current UI language.
  const screenWarningsRef = useRef(new Set<string>());
  // Tab + layer pairs already told that new objects land on a hidden current layer (hiddenCurrentLayerNote).
  const hiddenLayerWarnedRef = useRef(new Set<string>());
  const hiddenLayerNotice = useRef<{ notice: string; tabId: string; layer: string } | null>(null);
  const editLangRef = useRef(uiLang);
  editLangRef.current = uiLang;
  const [editNotice, setEditNotice] = useState<string | null>(null);
  const [pendingHoleNotice, setPendingHoleNotice] = useState<{ notices: HoleCountNotice[]; doc: CadDocument } | null>(null);
  const pendingCallbacksRef = useRef<Map<number, ((applied: boolean, rejected?: boolean, finalDoc?: CadDocument) => void) | undefined>>(new Map());
  const computedCommitResultsRef = useRef<Map<number, { applied: boolean; rejected: boolean; warnings: string[]; finalDoc?: CadDocument; holeNotices?: HoleCountNotice[] }>>(new Map());
  const [settledCommitIds, setSettledCommitIds] = useState<number[]>([]);

  useLayoutEffect(() => {
    if (settledCommitIds.length === 0) return;
    // Out-of-order safe: an ID is undrained iff it is still registered in `pendingCallbacksRef`
    // (never skipped if a higher-ID urgent commit drained first while a lower-ID transition was pending!)
    const ready = settledCommitIds.filter((id) => pendingCallbacksRef.current.has(id));
    if (ready.length === 0) return;
    const allWarnings: string[] = [];
    let latestHoleNotice: { notices: HoleCountNotice[]; doc: CadDocument } | null = null;
    for (const id of ready) {
      const res = computedCommitResultsRef.current.get(id);
      const cb = pendingCallbacksRef.current.get(id);
      computedCommitResultsRef.current.delete(id);
      pendingCallbacksRef.current.delete(id);
      if (res) {
        allWarnings.push(...res.warnings);
        if (res.holeNotices?.length && res.finalDoc) {
          latestHoleNotice = { notices: res.holeNotices, doc: res.finalDoc };
        }
        cb?.(res.applied, res.rejected, res.finalDoc);
      } else {
        cb?.(false, false);
      }
    }
    if (allWarnings.length > 0) appendLogs(allWarnings);
    const onScreen = allWarnings.filter((w) => screenWarningsRef.current.has(w));
    if (onScreen.length) {
      const last = onScreen[onScreen.length - 1];
      setEditNotice(isoLinkDisplayText(last, editLangRef.current) ?? last);
    }
    // ISOLINK: after an edit of a linked view was undone, show its 1-click actions (never over a running command).
    const isoManage = pendingIsoLinkManageRef.current;
    pendingIsoLinkManageRef.current = null;
    if (isoManage && !activeCommandRef.current) {
      applyActionResultRef.current?.(isoManage.result, false, true);
    }
    if (latestHoleNotice) setPendingHoleNotice(latestHoleNotice);
  }, [settledCommitIds, appendLogs]);

  const commitDocChange = useCallback(
    (
      patch: (d: CadDocument) => CadDocument,
      pushUndo = true,
      opts?: {
        onOutcome?: (applied: boolean, rejected?: boolean, finalDoc?: CadDocument) => void;
        priorityEntityIds?: ReadonlySet<string>;
        /** Points the solver keeps in place (sketch-dimension grip drags). */
        solveAnchors?: MinimalChangeAnchors;
        skipConstraintSolve?: boolean;
        preFinalized?: boolean;
        placementView?: PlacementView;
        allowBlockFieldRemoval?: boolean;
        undoLabel?: string;
        /** Without a new undo step: the change completes the last one (a placed copy's values) and is unsaved work. */
        amendsLastStep?: boolean;
        /** Notifies the caller of the exact snapshot pushed onto the undo stack (used for COPY session collapse). */
        onUndoSnapshot?: (snapshot: CadDocument) => void;
      },
    ) => {
      if (getAppUpdateState().status === 'installing') {
        opts?.onOutcome?.(false, true);
        return;
      }
      const reqId = ++commitSeqRef.current;
      const targetTabId = currentTab.tabId;
      pendingCallbacksRef.current.set(reqId, opts?.onOutcome);
      const recordOutcome = (applied: boolean, warnings: string[], rejected = false, finalDoc?: CadDocument, holeNotices?: HoleCountNotice[]) => {
        // Guard against React concurrent transition rebase replaying an already-drained updater!
        if (!pendingCallbacksRef.current.has(reqId)) return;
        computedCommitResultsRef.current.set(reqId, { applied, rejected, warnings, finalDoc, holeNotices });
      };

      setTabs((prev) => {
        const targetIdx = prev.findIndex((t) => t.tabId === targetTabId);
        if (targetIdx < 0) {
          recordOutcome(false, [], true);
          return prev;
        }
        const tab = prev[targetIdx];
        const warningSet = new Set<string>();
        const holeNotices: HoleCountNotice[] = [];
        const recordHoleNotice = (notice: HoleCountNotice) => {
          holeNotices.push(notice);
        };
        // A hatch moved away from a boundary that stayed keeps its shape and loses associativity (skravering-areal-01).
        let detachedFills = 0;
        let detachedLine = '';
        const countDetached = () => {
          warningSet.delete(detachedLine);
          detachedLine = `HATCH: ${++detachedFills} hatch(es) kept their new shape and are no longer associative: a boundary stayed in place (locked, frozen, off or not selected).`;
          warningSet.add(detachedLine);
        };
        // A hatch on an arc that STRETCH reshaped kept its shape because its new outline does not close (counted once each).
        const keptFillIds = new Set<string>();
        let keptLine = '';
        const countKept = (entity: CadEntity) => {
          keptFillIds.add(entity.id);
          warningSet.delete(keptLine);
          const n = keptFillIds.size;
          keptLine = formatUi(tUi(n === 1 ? 'hatch.arcStretchKept.one' : 'hatch.arcStretchKept.many', editLangRef.current), { n });
          warningSet.add(keptLine);
        };
        let detachedRegionDims = 0;
        const countDetachedRegionDim = () => {
          detachedRegionDims++;
        };
        const emitDetachedRegionDimNotice = () => {
          if (detachedRegionDims <= 0) return;
          const text = formatUi(
            tUi(detachedRegionDims === 1 ? 'dims.regionLinkDetached.one' : 'dims.regionLinkDetached.many', editLangRef.current),
            { n: detachedRegionDims },
          );
          screenWarningsRef.current.add(text);
          warningSet.add(text);
        };

        // Isolated BEDIT undo/redo stack — runs full associative repair & live sync inside block geometry!
        if (tab.beditSession) {
          let nextDoc = patch(tab.doc);
          if (nextDoc === tab.doc) {
            recordOutcome(false, []);
            return prev;
          }
          if (nextDoc.isoLinks?.length) {
            const note = isoLinkText('modelOnly');
            screenWarningsRef.current.add(note);
            recordOutcome(false, [note], true);
            return prev;
          }
          if (pushUndo) {
            const fieldWarning = getBlockEditorFieldWarning(
              tab.doc.entities, nextDoc.entities, tab.beditSession.fields, opts?.allowBlockFieldRemoval ?? false,
            );
            if (fieldWarning) {
              recordOutcome(false, [fieldWarning], true);
              return prev;
            }
            nextDoc = repairDimensionVertexRefs(tab.doc, nextDoc, countDetachedRegionDim);
            emitDetachedRegionDimNotice();
            nextDoc = syncAssociativeHatches(syncAssociativeDimensions(nextDoc, tab.doc, recordHoleNotice), tab.doc, countDetached, countKept);
            nextDoc = syncDocumentTables(nextDoc);
            if (getLastUnlinkedDimEdit(nextDoc) && getLastUnlinkedDimEdit(nextDoc) === getLastUnlinkedDimEdit(tab.doc)) {
              nextDoc = clearLastUnlinkedDimEdit(nextDoc);
            }
          }
          const pushedBedit = pushUndo
            ? pushUndoToStack(
                tab.beditSession.undoStack,
                tab.doc,
                tab.beditSession.undoControl,
                tab.beditSession.undoGroupStarts,
                tab.beditSession.undoMarks,
              )
            : null;
          if (pushedBedit && tab.beditSession.undoControl !== 'NONE') {
            nameUndoStep(tab.doc, opts?.undoLabel);
            opts?.onUndoSnapshot?.(tab.doc);
          }
          recordOutcome(true, Array.from(warningSet), false, nextDoc, holeNotices.length ? holeNotices : undefined);
          const nextTab: DocTabState = {
            ...tab,
            doc: nextDoc,
            editRevision: pushedBedit ? tab.editRevision + 1 : tab.editRevision,
            beditSession: pushedBedit
              ? {
                  ...tab.beditSession,
                  undoStack: pushedBedit.undoStack,
                  undoGroupStarts: pushedBedit.undoGroupStarts,
                  undoMarks: pushedBedit.undoMarks,
                  redoStack: tab.beditSession.undoControl === 'NONE' ? tab.beditSession.redoStack : [],
                  dirty: true,
                }
              : tab.beditSession,
          };
          return prev.map((t, i) => (i === targetIdx ? nextTab : t));
        }

        let nextDoc = updateSheetBars(tab.doc, patch(tab.doc));
        if (nextDoc === tab.doc) {
          recordOutcome(false, []);
          return prev;
        }
        // gruppe-navn-01: a group left with one object or none is removed, and a new or copied group gets a free name.
        if (nextDoc.entities !== tab.doc.entities || nextDoc.layouts !== tab.doc.layouts || nextDoc.groups !== tab.doc.groups) {
          const tidy = tidyGroups(tab.doc, nextDoc, trUi('Group', editLangRef.current, 'groupname'));
          nextDoc = tidy.doc;
          if (tidy.dissolved.length) {
            warningSet.add(formatUi(tUi(tidy.dissolved.length === 1 ? 'group.dissolved.one' : 'group.dissolved.many', editLangRef.current), { names: tidy.dissolved.map((n) => `"${n}"`).join(', ') }));
          }
        }
        if (pushUndo) {
          // 1. Active Trace non-destructive routing & base-drawing protection (no-op undo prevented on block!)
          const traceRes = routeAndProtectActiveTrace(tab.doc, nextDoc);
          if (traceRes.blockedBaseEdit) {
            warningSet.add(trBi("TRACE mode active: base drawing is protected (read-only). Exit Trace to edit base geometry.", "Trace er aktiv: Grundtegningen er skrivebeskyttet. Afslut Trace for at redigere geometrien.", uiLang));
            recordOutcome(false, Array.from(warningSet), true);
            return prev;
          }
          nextDoc = traceRes.doc;

          // 2. Enforce active `fix` parametric constraints so MOVE/STRETCH/grips cannot displace fixed entities!
          // (Skip during UNITSWITCH or active TRACE mode, where base geometry is strictly read-only.)
          const isUnitSwitch = tab.doc.settings.units !== nextDoc.settings.units;
          const isTraceActive = Boolean(nextDoc.activeTraceId);
          const isPreFinalized = Boolean(opts?.preFinalized);
          if (!isPreFinalized) {
            // Whole-entity Fix restores changed geometry; a point-level Fix only blocks edits that move its pinned point
            // (e.g. MOVE of the line), so gripping/lengthening the free end still works.
            const prevFixIds = new Set(
              (tab.doc.constraints ?? []).filter((c) => c.kind === 'fix').flatMap((c) => c.entityIds),
            );
            const nextFixIds = new Set(
              (nextDoc.constraints ?? []).filter((c) => c.kind === 'fix').flatMap((c) => c.entityIds),
            );
            const wholeFixIds = new Set(
              (nextDoc.constraints ?? []).filter((c) => isWholeEntityFix(c)).flatMap((c) => c.entityIds),
            );
            const pointFixList = (nextDoc.constraints ?? []).filter((c) => isPointFix(c));
            if (!isTraceActive && !isUnitSwitch && prevFixIds.size > 0 && nextFixIds.size > 0) {
              const prevById = new Map(tab.doc.entities.map((e) => [e.id, e]));
              let blockedFix = 0;
              let blockedPinRemap = false;
              const pinTolerance = opts?.skipConstraintSolve ? CONSTRAINT_SOLVE_TOLERANCE : undefined;
              const pinnedEntities = nextDoc.entities.map((e) => {
                if (!prevFixIds.has(e.id) || !nextFixIds.has(e.id)) return e;
                const prevE = prevById.get(e.id);
                if (!prevE || prevE === e) return e;
                if (!wholeFixIds.has(e.id)) {
                  if (!movesPinnedPoint(pointFixList, e, pinTolerance, { entity: prevE, constraints: tab.doc.constraints ?? [] })) return e;
                  blockedFix++;
                  blockedPinRemap ||= nextDoc.constraints !== tab.doc.constraints;
                  return prevE;
                }
                const restored = restoreFixedEntityGeometry(prevE, e);
                if (JSON.stringify(restored) !== JSON.stringify(e)) {
                  blockedFix++;
                  return restored;
                }
                return e;
              });
              if (blockedFix) {
                warningSet.add(paramMsg('fixedCount', { n: blockedFix }));
                // A failed topology edit must leave both the old geometry and the old endpoint references in place.
                if (blockedPinRemap) {
                  recordOutcome(false, Array.from(warningSet), true);
                  return prev;
                }
                nextDoc = { ...nextDoc, entities: pinnedEntities };
              }
            }

            // 2.5. Centrally prune stale polyline-topology indices BEFORE orphaned constraints whenever base entities changed (skip in TRACE!)
            if (!isTraceActive && nextDoc.entities !== tab.doc.entities && (nextDoc.constraints?.length ?? 0) > 0) {
              nextDoc = pruneStalePolylineTopologyConstraints(tab.doc, nextDoc, (a, b, inc) =>
                resolveCoincidentPointIndices(a, b, undefined, undefined, undefined, inc),
              );
              nextDoc = pruneOrphanedConstraints(nextDoc);
            }

            // 2.6. Reject edits that collapse any CONSTRAINED line, polyline edge, circle, or arc to zero length/radius
            // BEFORE solving (catches STRETCH/grip collapse even when constraints like `coincident` would still converge,
            // while skipping UNITSWITCH scaling and leaving unconstrained geometry untouched!).
            if (!isTraceActive && !isUnitSwitch && hasCollapsedConstrainedEntity(tab.doc, nextDoc, true)) {
              warningSet.add(paramMsg('collapseRejected'));
              recordOutcome(false, Array.from(warningSet), true);
              return prev;
            }

            // 3. Re-solve active 2D parametric constraints safely (skip in TRACE so markup NEVER alters base entities!)
            if (!isTraceActive && !opts?.skipConstraintSolve && (nextDoc.constraints?.length ?? 0) > 0) {
              // The solver re-syncs associative hatches without the previous document: detach the hatches the user
              // moved away from a boundary that stayed first, or the solver would pull them back onto it.
              nextDoc = syncAssociativeHatches(nextDoc, tab.doc, countDetached, countKept);
              const solveScope = computeSolveScope(tab.doc, nextDoc, opts?.priorityEntityIds);
              if (solveScope.fullSolve || solveScope.priorityEntityIds || solveScope.scopeEntityIds) {
                const solved = solveConstraintsSafe(
                  nextDoc,
                  opts?.solveAnchors
                    ? { ...solveScope, minimalChange: opts.solveAnchors }
                    : solveScope.priorityEntityIds || solveScope.scopeEntityIds ? solveScope : undefined,
                );
                let mergedHealthyComponents = false;
                let keptEditWithBrokenConstraints = false;
                if (solved.rolledBack) {
                  // If the edit (or the solver pass responding to it, e.g. MOVE onto fixed anchor) collapsed a constrained entity,
                  // abort the commit cleanly (no undo entry, no dirty flag, no broken constraints left behind).
                  if (
                    !isUnitSwitch &&
                    (solved.collapsedDuringSolve || hasCollapsedConstrainedEntity(tab.doc, nextDoc, false))
                  ) {
                    warningSet.add(paramMsg('collapseRejected'));
                    recordOutcome(false, Array.from(warningSet), true);
                    return prev;
                  }
                  // Evaluate each touched component independently: reject if any previously-satisfied component fails,
                  // or merge solved healthy components when rollback was caused solely by a pre-existing broken component.
                  if (!isUnitSwitch) {
                    const resolved = resolveGeometryEditRollback(tab.doc, nextDoc, solveScope.priorityEntityIds);
                    if (resolved.reject) {
                      warningSet.add(solved.warning ?? paramMsg('editRejected'));
                      recordOutcome(false, Array.from(warningSet), true);
                      return prev;
                    }
                    const isPureGeomEdit =
                      nextDoc.constraints === tab.doc.constraints &&
                      nextDoc.parameters === tab.doc.parameters &&
                      Boolean(solveScope.priorityEntityIds && solveScope.priorityEntityIds.size > 0);
                    mergedHealthyComponents = resolved.merged;
                    keptEditWithBrokenConstraints = isPureGeomEdit && !resolved.merged;
                    nextDoc = resolved.doc;
                  } else {
                    nextDoc = solved.doc;
                  }
                } else {
                  if (!isUnitSwitch && hasCollapsedConstrainedEntity(nextDoc, solved.doc, true)) {
                    warningSet.add(paramMsg('collapseRejected'));
                    recordOutcome(false, Array.from(warningSet), true);
                    return prev;
                  }
                  nextDoc = solved.doc;
                }
                if (mergedHealthyComponents) {
                  warningSet.add(paramMsg('solvedHealthy'));
                } else if (keptEditWithBrokenConstraints) {
                  warningSet.add(paramMsg('editKeptBroken'));
                } else if (solved.warning) {
                  warningSet.add(solved.warning);
                } else if (!solved.converged && solved.satisfiedCount < solved.totalCount) {
                  warningSet.add(
                    paramMsg('solverPartial', { ok: solved.satisfiedCount, total: solved.totalCount, err: solved.maxError.toFixed(3) }),
                  );
                }
              }
            }
          }

          // 4. Repair polyline/spline vertex refs after FILLET/REVERSE topology changes, heal smart wall openings & reroute electrical wires, then sync associative dims, hatches, worksheets & table formulas!
          // (Skipped while active TRACE mode is enabled so markup commits NEVER alter base-drawing entities or dimensions!)
          if (!isTraceActive) {
            if (!isPreFinalized) {
              nextDoc = repairDimensionVertexRefs(tab.doc, nextDoc, countDetachedRegionDim);
              emitDetachedRegionDimNotice();
            }
            if (nextDoc.entities !== tab.doc.entities) {
              if (nextDoc.entities.some((e) => e.type === 'mline' && (e.openings?.length ?? 0) > 0)) {
                const healed = healSmartWallOpenings(nextDoc);
                nextDoc = healed.doc;
                if (healed.detachedCount > 0) {
                  warningSet.add('A door/window is no longer on its wall leg (the door or the wall moved) — its opening was closed. Run WALLOPENING on it to cut the new opening (or Undo).');
                }
                if (healed.closedBlocked > 0) {
                  warningSet.add('A door/window no longer fits on its straight wall piece (corner or wall end) — its opening was closed. Move it back and run WALLOPENING again (or Undo).');
                }
                // Warn once, when this edit touched the blocked door or its wall (not on every later edit)
                const prevEntities = tab.doc.entities;
                const touched = (id: string) => prevEntities.find((p) => p.id === id) !== nextDoc.entities.find((p) => p.id === id);
                // the wall counts only when its geometry changed (not when another opening in it moved)
                const wallMoved = (id: string) => {
                  const a = prevEntities.find((p) => p.id === id);
                  const w = nextDoc.entities.find((p) => p.id === id);
                  if (!a || !w || a.type !== 'mline' || w.type !== 'mline') return a !== w;
                  return a.points !== w.points || a.width !== w.width || a.justification !== w.justification || a.closed !== w.closed;
                };
                if (healed.blocked.some((bl) => touched(bl.insertId) || wallMoved(bl.wallId))) {
                  warningSet.add('A door/window now runs into a wall corner or past a wall end — its opening stays where it was. Move it back along the wall.');
                }
              }
              if (nextDoc.entities.some(isRail) && railIndex(nextDoc).invalid.size) {
                const text = trUi('Select one unlocked horizontal or vertical line in model space.', editLangRef.current);
                screenWarningsRef.current.add(text);
                recordOutcome(false, [text], true);
                return prev;
              }
              if ((nextDoc.wireNets?.length ?? 0) > 0) {
                const rerouted = rerouteConnectedWires(nextDoc);
                if (rerouted.blocked) {
                  const text = trUi('No clear route. Pick another point on the rail or press Esc.', editLangRef.current);
                  screenWarningsRef.current.add(text);
                  recordOutcome(false, [text], true);
                  return prev;
                }
                nextDoc = rerouted.doc;
                if (rerouted.removedWithComponentCount > 0) {
                  const n = rerouted.removedWithComponentCount;
                  const lostRail = tab.doc.entities.some(isRail) && tab.doc.entities.some(e =>
                    isRail(e) && !nextDoc.entities.some(x => isRail(x) && x.rail.key === e.rail.key));
                  const text = lostRail
                    ? n === 1 ? trUi('One wire removed with the rail', editLangRef.current)
                      : n + ' · ' + trUi('Removed wires after deleting the rail', editLangRef.current)
                    : formatUi(tUi(n === 1 ? 'wires.removedWithSymbol.one' : 'wires.removedWithSymbol.many', editLangRef.current), { n });
                  screenWarningsRef.current.add(text);
                  warningSet.add(text);
                }
              }
            }
            // ISOLINK: regenerate linked iso views from their originals in this same undo step.
            const isoSync = syncIsoLinks(tab.doc, nextDoc);
            nextDoc = isoSync.doc;
            for (const w of isoSync.warnings) {
              warningSet.add(w);
              if (isoLinkShowsOnDrawing(w)) screenWarningsRef.current.add(w);
            }
            const blockedManage = isoSync.blockedLinkId ? isoLinkBlockedManage(nextDoc, isoSync.blockedLinkId) : null;
            if (blockedManage) pendingIsoLinkManageRef.current = { tabId: targetTabId, result: blockedManage };
            if (isoSync.blockedLinkId) {
              recordOutcome(false, isoSync.warnings, true, tab.doc);
              return prev;
            }
            nextDoc = syncAssociativeHatches(syncAssociativeDimensions(nextDoc, tab.doc, recordHoleNotice), tab.doc, countDetached, countKept);
            if (nextDoc.entities !== tab.doc.entities) {
              const wsIds = nextDoc.entities.filter((e) => e.type === 'table' && e.worksheetBinding).map((e) => e.id);
              for (const wsId of wsIds) {
                nextDoc = refreshLiveWorksheet(nextDoc, wsId);
              }
            }
            nextDoc = syncDocumentTables(nextDoc);
          }
          // Drawing on a current layer that is off or frozen: say so on screen once per layer (gns-lag-blokke-01).
          const hiddenNote = hiddenCurrentLayerNote(tab.doc, nextDoc, tab.tabId, hiddenLayerWarnedRef.current);
          if (hiddenNote) {
            const text = commandHistoryLine(hiddenNote, editLangRef.current);
            hiddenLayerNotice.current = { notice: text, tabId: tab.tabId, layer: nextDoc.currentLayer };
            screenWarningsRef.current.add(text);
            warningSet.add(text);
          }
          // Prevent an earlier MOVE/STRETCH/ROTATE/SCALE unlinked-dim analysis from leaking onto unrelated commits.
          if (getLastUnlinkedDimEdit(nextDoc) && getLastUnlinkedDimEdit(nextDoc) === getLastUnlinkedDimEdit(tab.doc)) {
            nextDoc = clearLastUnlinkedDimEdit(nextDoc);
          }
          // Manual edits inherit cumulative AI commit IDs but clear single-step AI meta so unrelated Undo never reverts UNITS!
          nextDoc = {
            ...nextDoc,
            [AGENT_COMMITS_SYM]: getActiveAgentCommitIds(tab.doc),
            [AGENT_COMMIT_META_SYM]: undefined,
          } as TrackedCadDocument;
        }

        const undoSnapshot = pushUndo ? historySnapshot(tab.doc, opts?.placementView) : null;
        const pushedMain = undoSnapshot
          ? pushUndoToStack(tab.undoStack, undoSnapshot, tab.undoControl, tab.undoGroupStarts, tab.undoMarks)
          : null;
        let selectedIds = tab.selectedIds;
        if (selectedIds.size > 0 && nextDoc.entities.length < tab.doc.entities.length &&
            tab.doc.activeSpace === 'model' && nextDoc.activeSpace === 'model' &&
            !tab.doc.activeTraceId && !nextDoc.activeTraceId) {
          // Remove deleted model objects from the selection in the same commit as the geometry.
          const survivingIds = new Set(nextDoc.entities.map((entity) => entity.id));
          selectedIds = new Set([...selectedIds].filter((id) => survivingIds.has(id)));
        }
        recordOutcome(true, Array.from(warningSet), false, nextDoc, holeNotices.length ? holeNotices : undefined);
        if (undoSnapshot) {
          nameUndoStep(undoSnapshot, opts?.undoLabel);
          if (tab.undoControl !== 'NONE') opts?.onUndoSnapshot?.(undoSnapshot);
        }
        // A setting or named view changed without undo history is still unsaved work (Undo cannot restore it).
        const edited = pushUndo || Boolean(opts?.amendsLastStep) || changesSavedContentWithoutUndo(tab.doc, nextDoc);
        const nextTab: DocTabState = {
          ...tab,
          doc: nextDoc,
          selectedIds,
          undoStack: pushedMain ? pushedMain.undoStack : tab.undoStack,
          undoGroupStarts: pushedMain ? pushedMain.undoGroupStarts : tab.undoGroupStarts,
          undoMarks: pushedMain ? pushedMain.undoMarks : tab.undoMarks,
          redoStack: pushUndo && tab.undoControl !== 'NONE' ? [] : tab.redoStack,
          dirty: edited ? true : tab.dirty,
          editRevision: edited ? tab.editRevision + 1 : tab.editRevision,
        };
        return prev.map((t, i) => (i === targetIdx ? nextTab : t));
      });
      // Tagged in the EXACT same React lane/transition as setTabs; keeps any still-undrained IDs regardless of commit order!
      const pendingCallbacks = pendingCallbacksRef.current;
      setSettledCommitIds((prev) => [...prev.filter((id) => pendingCallbacks.has(id)), reqId]);
    },
    [currentTab.tabId, uiLang],
  );

  // Keep the dock's steps while a modal is on top. Persistent workspace tools (Layers, Properties,
  // calculator, parameters and constraints) have no pending command and do not own drawing undo.
  const { undoStack, redoStack } = currentTab.beditSession ?? currentTab;
  const historyOwner = currentTab.beditSession?.historyId ?? currentTab.tabId;
  const [, refreshHistory] = useState(0);
  const openHistory = (name: string) =>
    new PanelUndo(name, undoStack, redoStack, historyOwner, () => refreshHistory(n => n + 1));
  // Keep the opening boundary and draft steps mounted, but suspend them on other drawings.
  const dockHistory = useMemo(() => {
    if (!toolPanel || toolPanel.id === 'calc') return null;
    const name = toolPanel.id === 'array' && toolPanel.tab?.startsWith('edit:') ? 'ARRAYEDIT' : toolPanel.id.toUpperCase();
    return openHistory(name);
  }, [toolPanel]);
  // Illustrator → Laser steps aside to show an Apply in the drawing and then comes back: the same opening, so it
  // keeps its opening boundary and draft steps, and Ctrl+Z inside it still undoes that Apply (bank-f-002-06).
  const historyDialog: ActiveDialog = dialog ?? (aiLaserParked ? 'aiToLaser' : null);
  const modalHistory = useMemo(() => {
    if (!historyDialog || ['parameters', 'constraints', 'help', 'feedback', 'update', 'saveAs', 'renameDrawing',
      'batchExport', 'defaultApps', 'units'].includes(historyDialog)) return null;
    return openHistory(historyDialog.toUpperCase());
  }, [historyDialog]);
  const dockUndo = dockHistory?.forOwner(historyOwner) ?? null;
  const modalHistoryHere = modalHistory?.forOwner(historyOwner) ?? null;
  // While the studio is stepped aside, Ctrl+Z belongs to the drawing.
  const modalUndo = dialog ? modalHistoryHere : null;
  const panelUndo = modalUndo ?? dockUndo;
  useLayoutEffect(() => {
    dockUndo?.sync(undoStack, redoStack);
    modalHistoryHere?.sync(undoStack, redoStack);
  }, [dockUndo, modalHistoryHere, undoStack, redoStack]);

  const panelTab = useRef(currentTab.tabId);
  useLayoutEffect(() => {
    if (panelTab.current === currentTab.tabId) return;
    panelTab.current = currentTab.tabId;
    if (toolPanel?.id === 'array') closeToolPanel();
    if (dialog === 'mtext' || dialog === 'block' || dialog === 'hatch') setDialog(null);
    setBlockCreateDraft(null);
    setMtextDraft(null);
    clearDialogDraft('MTEXT');
    const plotPick = plotWindowReturnRef.current;
    plotWindowReturnRef.current = null;
    if (plotPick && plotPick.returnSpace !== 'model') {
      // A window pick temporarily showed Model. Restore the original sheet on its own tab.
      setTabs(prev => prev.map(tab => tab.tabId === plotPick.tabId && tab.doc.layouts.some(l => l.id === plotPick.returnSpace)
        ? { ...tab, doc: { ...tab.doc, activeSpace: plotPick.returnSpace } }
        : tab));
    }
    cliActions.current?.clear();
  }, [currentTab.tabId, toolPanel, closeToolPanel, dialog, setTabs]);

  const runInCommandUndo = useCallback(
    (res: CommandActionResult, onOutcome?: (outcome: 'ok' | 'empty' | 'blocked_trace') => void) => {
      if (res.undoRedo !== 'undo') {
        setActiveCommand(res.nextState);
        if (res.selection !== undefined) {
          setSelectedIds(new Set(res.selection));
        }
        if (res.logs && res.logs.length > 0) {
          appendLogs(res.logs);
        }
        onOutcome?.('ok');
        return;
      }
      const activeStack = currentTab.beditSession ? currentTab.beditSession.undoStack : currentTab.undoStack;
      if (activeStack.length === 0) {
        appendLogs([nothingToUndoLine()]);
        onOutcome?.('empty');
        return;
      }
      setCommandOutcome(null);
      const prevActive = activeCommand;
      const restoredDoc = activeStack[activeStack.length - 1];
      let nextActive = res.nextState;
      if (nextActive && !currentTab.beditSession) {
        nextActive = syncCommandStateWithDoc(nextActive, restoredDoc);
      }
      setActiveCommand(nextActive);
      let stepOutcome: 'ok' | 'empty' | 'blocked_trace' = 'empty';
      mutateTab((tab) => {
        const applied = applyUndoOnTab(tab);
        stepOutcome = applied.outcome;
        if (applied.outcome === 'ok' && prevActive?.name === 'COPY' && applied.undoneSnapshot && applied.redoSnapshot) {
          const sess = copyUndoSessionRef.current;
          if (sess && sess.tabId === tab.tabId && sess.snapshots[sess.snapshots.length - 1] === applied.undoneSnapshot) {
            sess.snapshots.pop();
            if (sess.redoSnapshots[sess.redoSnapshots.length - 1] !== applied.redoSnapshot) {
              sess.redoSnapshots.push(applied.redoSnapshot);
            }
          }
        }
        return applied.tab;
      });
      queueMicrotask(() => {
        if (stepOutcome !== 'ok') {
          setActiveCommand((cur) => (cur === nextActive ? prevActive : cur));
        }
        if (stepOutcome === 'blocked_trace') {
          appendLogs(['TRACE mode active: base drawing is protected (read-only). Exit Trace to undo base-model edits.']);
        } else if (stepOutcome === 'ok') {
          if (res.logs && res.logs.length > 0) {
            appendLogs(res.logs);
          } else {
            appendLogs(['Command step undone.']);
          }
        } else {
          appendLogs([nothingToUndoLine()]);
        }
        onOutcome?.(stepOutcome);
      });
    },
    [activeCommand, appendLogs, currentTab.beditSession, currentTab.undoStack, mutateTab],
  );

  const handleUndo = useCallback(
    (skipActiveCheck?: unknown, onOutcome?: (outcome: 'ok' | 'empty' | 'blocked_trace') => void) => {
    spaceWholeRef.current = null;
    const skipActive = skipActiveCheck === true;
    // A pick temporarily belongs to its panel. Undo returns to it, or removes the first
    // plot corner before returning. Do not lose the saved paper space or the dialog draft.
    if (!modalUndo && activeCommand?.name === 'UX_PICK') {
      if (activeCommand.stepUndoStack?.length) {
        runInCommandUndo(undoActiveCommand(activeCommand, doc, null, 0), onOutcome);
      } else {
        endUxPick(activeCommand.mode);
        const name = activeCommand.mode?.split('-')[0].toUpperCase();
        appendLogs([historyLine('{cmd}: Undid last step.', { cmd: name ?? 'PLOT' })]);
        onOutcome?.('ok');
      }
      return;
    }
    if (panelUndo && (modalUndo || !activeCommand || skipActive)) {
      const result = panelUndo.undo(undoStack, selectedIds);
      if (result) {
        if (result.selection && panelUndo.name === 'ARRAYEDIT') {
          closeToolPanel();
          runInCommandUndo({ ...result, nextState: startCommand('ARRAYEDIT', doc, new Set()).nextState }, onOutcome);
        } else {
          runInCommandUndo({ ...result, nextState: activeCommand }, onOutcome);
        }
        return;
      }
    } else if (activeCommand && skipActive) {
      clearAllCommands();
    } else if (activeCommand) {
      const ctrlZAction = classifyActiveCommandCtrlZ(activeCommand);
      if (ctrlZAction === 'step_undo') {
        const pickTol = 10 / Math.max(doc.camera.zoom, MIN_CAMERA_ZOOM);
        const res = undoActiveCommand(
          activeCommand,
          doc,
          cursorWorldRef.current,
          pickTol,
          prevSelectionByTabRef.current.get(currentTab.tabId),
        );
        runInCommandUndo(res, onOutcome);
        return;
      }
      if (ctrlZAction === 'cancel_only') {
        if (activeCommand.name === 'STRETCH' || activeCommand.name === 'MSTRETCH') {
          setSelectedIds(new Set());
        }
        clearAllCommands();
        appendLogs(['*Cancel*']);
        return;
      }
      return;
    }

    setCommandOutcome(null);
    setUxOverlay((prev) => (prev?.gapFor?.whenIdle ? withoutGapMarks(prev) : prev));
    if (!activeCommand || skipActive) finalizeCopyUndoSession();
    let undoOutcome: 'ok' | 'empty' | 'blocked_trace' = 'empty';
    let poppedUndoLabel: string | undefined;
    mutateTab((tab) => {
      if (typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M10_UNDO_SKIP')) {
        undoOutcome = 'ok';
        return tab;
      }
      if (panelUndo && !panelUndo.canUndoDocument((tab.beditSession ?? tab).undoStack)) return tab;
      const applied = applyUndoOnTab(tab);
      undoOutcome = applied.outcome;
      poppedUndoLabel = applied.label;
      return applied.tab;
    });
    queueMicrotask(() => {
      if (undoOutcome === 'blocked_trace') {
        clearCliHint();
        clearRibbonHighlight();
        appendLogs(['TRACE mode active: base drawing is protected (read-only). Exit Trace to undo base-model edits.']);
      } else if (undoOutcome === 'ok') {
        const removedRail = trUi('Removed wires after deleting the rail', editLangRef.current);
        const removedOne = trUi('One wire removed with the rail', editLangRef.current);
        setFileNotice(message => message === removedOne || message?.endsWith(' · ' + removedRail) ? null : message);
        clearUnlinkedDimBannerSuppression(unlinkedDimNoticeSuppressedRef.current, doc.id);
        appendLogs([poppedUndoLabel ? `UNDO: ${poppedUndoLabel}` : 'UNDO']);
      } else {
        clearCliHint();
        clearRibbonHighlight();
        appendLogs([nothingToUndoLine()]);
      }
      onOutcome?.(undoOutcome);
    });
  }, [activeCommand, clearAllCommands, currentTab.tabId, doc, mutateTab, appendLogs, runInCommandUndo, endUxPick, panelUndo, modalUndo, undoStack, selectedIds, closeToolPanel]);

  const handleRedo = useCallback(
    (onOutcome?: (outcome: 'ok' | 'empty' | 'blocked_trace') => void) => {
      setCommandOutcome(null);
      setUxOverlay((prev) => (prev?.gapFor?.whenIdle ? withoutGapMarks(prev) : prev));
      if (panelUndo?.redoDraft(redoStack, ids => setSelectedIds(new Set(ids)))) {
        appendLogs(['REDO']);
        onOutcome?.('ok');
        return;
      }
      let redoOutcome: 'ok' | 'empty' | 'blocked_trace' = 'empty';
      let redoneDoc: CadDocument | undefined;
      let poppedRedoLabel: string | undefined;
    mutateTab((tab) => {
      if (panelUndo && !panelUndo.canRedoDocument((tab.beditSession ?? tab).redoStack)) return tab;
      if (tab.beditSession) {
        if (tab.beditSession.redoStack.length === 0) return tab;
        const next = tab.beditSession.redoStack[tab.beditSession.redoStack.length - 1];
        redoOutcome = 'ok';
        redoneDoc = next;
        const undoSnapshot = tab.doc;
        poppedRedoLabel = moveRedoNameToUndo(next, undoSnapshot);
        if (activeCommandRef.current?.name === 'COPY') {
          const sess = copyUndoSessionRef.current;
          if (sess && sess.tabId === tab.tabId && sess.bedit && sess.redoSnapshots[sess.redoSnapshots.length - 1] === next) {
            sess.redoSnapshots.pop();
            if (!sess.snapshots.includes(undoSnapshot)) sess.snapshots.push(undoSnapshot);
          }
        }
        return {
          ...tab,
          doc: {
            ...next,
            camera: tab.doc.camera,
            settings: restoreSourceUnitDeclaration(tab.doc.settings, next.settings),
            activeSpace: tab.doc.activeSpace,
            tiledVports: tab.doc.tiledVports,
          },
          beditSession: {
            ...tab.beditSession,
            ...pushUndoToStack(
              tab.beditSession.undoStack,
              undoSnapshot,
              tab.beditSession.undoControl,
              tab.beditSession.undoGroupStarts,
              tab.beditSession.undoMarks,
            ),
            redoStack: tab.beditSession.redoStack.slice(0, -1),
            dirty: true,
          },
          selectedIds: new Set(),
          editRevision: tab.editRevision + 1,
        };
      }

      if (tab.redoStack.length === 0) return tab;
      const next = tab.redoStack[tab.redoStack.length - 1];
      if (tab.doc.activeTraceId) {
        const altersBaseOrExitsTrace =
          next.entities !== tab.doc.entities ||
          !layersStructurallyEqual(next.layers, tab.doc.layers) ||
          next.blocks !== tab.doc.blocks ||
          !(next.traces?.some((t) => t.id === tab.doc.activeTraceId));
        if (altersBaseOrExitsTrace) {
          redoOutcome = 'blocked_trace';
          return tab;
        }
      }
      redoOutcome = 'ok';
      redoneDoc = next;
      const nextCommitMeta = getAgentCommitMeta(next);
      const preserveViewFlags =
        nextCommitMeta?.changedLayerViewFlags === true
          ? false
          : Boolean(tab.doc.activeTraceId) ||
            (layersStructurallyEqual(next.layers, tab.doc.layers) &&
              (next.entities !== tab.doc.entities ||
                next.traces !== tab.doc.traces ||
                next.blocks !== tab.doc.blocks ||
                next.layouts !== tab.doc.layouts ||
                next.constraints !== tab.doc.constraints));
      const nextActiveSpace =
        tab.doc.activeSpace === 'model' || next.layouts.some((l) => l.id === tab.doc.activeSpace)
          ? tab.doc.activeSpace
          : next.activeSpace === 'model' || next.layouts.some((l) => l.id === next.activeSpace)
            ? next.activeSpace
            : 'model';
      const granularRedo = tab.doc.settings.granularUndo ?? true;
      const placementView = framedHistorySnapshots.get(next);
      const unitsChangedRedo = nextCommitMeta?.changedUnits === true || next.settings.units !== tab.doc.settings.units;
      const nextSettings = !granularRedo
        ? next.settings
        : unitsChangedRedo
          ? {
              ...tab.doc.settings,
              units: next.settings.units,
              linetypePatterns: next.settings.linetypePatterns,
              linetypeDefinitions: next.settings.linetypeDefinitions,
              precision: next.settings.precision,
              gridSpacing: next.settings.gridSpacing,
              snapSpacing: next.settings.snapSpacing,
              textHeight: next.settings.textHeight,
              filletRadius: next.settings.filletRadius,
              chamferDist1: next.settings.chamferDist1,
              chamferDist2: next.settings.chamferDist2,
              offsetDist: next.settings.offsetDist,
              mlineWidth: next.settings.mlineWidth,
              donutInner: next.settings.donutInner,
              donutOuter: next.settings.donutOuter,
              pdsize: next.settings.pdsize,
              hatchScale: next.settings.hatchScale,
              hatchGapTolerance: next.settings.hatchGapTolerance,
              dimDefaultOffset: next.settings.dimDefaultOffset,
            }
          : annotationSettingsAfterHistoryStep(tab.doc, next);
      const undoSnapshot = historySnapshot(tab.doc, placementView);
      poppedRedoLabel = moveRedoNameToUndo(next, undoSnapshot);
      if (activeCommandRef.current?.name === 'COPY') {
        const sess = copyUndoSessionRef.current;
        if (sess && sess.tabId === tab.tabId && !sess.bedit && sess.redoSnapshots[sess.redoSnapshots.length - 1] === next) {
          sess.redoSnapshots.pop();
          if (!sess.snapshots.includes(undoSnapshot)) sess.snapshots.push(undoSnapshot);
        }
      }
      const isolationChanged = next.layerIsolation !== tab.doc.layerIsolation;
      const currentLayerStep =
        next.currentLayer !== tab.doc.currentLayer &&
        next.entities === tab.doc.entities &&
        next.blocks === tab.doc.blocks &&
        next.layouts === tab.doc.layouts &&
        next.constraints === tab.doc.constraints;
      const redone: DocTabState = {
        ...tab,
        doc: {
          ...next,
          currentLayer:
            granularRedo && !isolationChanged && !currentLayerStep && next.layers.some((l) => l.name === tab.doc.currentLayer)
              ? tab.doc.currentLayer
              : next.currentLayer,
          layers: preserveViewFlags ? preserveViewLayerFlags(next.layers, tab.doc.layers) : next.layers,
          activeTraceId: tab.doc.activeTraceId ?? null,
          camera: granularRedo && !placementView && !unitsChangedRedo ? tab.doc.camera : next.camera,
          settings: restoreSourceUnitDeclaration(nextSettings, next.settings),
          activeSpace: nextActiveSpace,
          tiledVports: tab.doc.tiledVports,
        },
        ...pushUndoToStack(tab.undoStack, undoSnapshot, tab.undoControl, tab.undoGroupStarts, tab.undoMarks),
        redoStack: tab.redoStack.slice(0, -1),
        selectedIds: new Set(),
        dirty: true,
        editRevision: tab.editRevision + 1,
      };
      return matchesSavedCopy(redone) ? { ...redone, dirty: false } : redone;
    });
    queueMicrotask(() => {
      if (redoOutcome === 'blocked_trace') {
        clearCliHint();
        clearRibbonHighlight();
        appendLogs(['TRACE mode active: base drawing is protected (read-only). Exit Trace to redo base-model edits.']);
      } else if (redoOutcome === 'ok') {
        setActiveCommand((cur) => redoInActiveCommand(cur, redoneDoc));
        appendLogs([poppedRedoLabel ? `REDO: ${poppedRedoLabel}` : 'REDO']);
      } else {
        clearCliHint();
        clearRibbonHighlight();
        appendLogs(['Nothing to redo.']);
      }
      onOutcome?.(redoOutcome);
    });
  }, [mutateTab, appendLogs, panelUndo, redoStack]);

  const setSelectedIds = useCallback(
    (ids: Set<string>) => {
      if (ids.size > 0) {
        prevSelectionByTabRef.current.set(currentTab.tabId, new Set(ids));
      }
      mutateTab((tab) => ({ ...tab, selectedIds: ids }));
    },
    [currentTab.tabId, mutateTab],
  );

  const sheetView = useSheetView(doc, currentTab.tabId, !!activeCommand, commitDocChange);

  const handleStartPlaceSymbol = useCallback(
    (
      block: BlockDefinition,
      displayName: string,
      scale: number,
      rotDeg: number,
      workflowId?: UsageWorkflowId,
      weldValues?: Record<string, string>,
    ) => {
      if (doc.activeSpace !== 'model' && !runsOnSheet(doc, 'PLACEBLOCK')) {
        appendLogs(['SYMBOLS: Switch to Model Space before placing symbols on canvas.']);
        return;
      }
      if (doc.activeTraceId) {
        appendLogs(['TRACE mode active: exit Trace before placing new symbol block definitions.']);
        return;
      }
      const stableStringify = (value: unknown): string => {
        if (value === null || typeof value !== 'object') return JSON.stringify(value);
        if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(',')}]`;
        const entries = Object.entries(value as Record<string, unknown>)
          .filter(([, v]) => v !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
      };
      // The unit is compared on its own below: a definition saved before blocks kept their unit still matches.
      const blockSignature = (def: BlockDefinition) => {
        const { name: _name, entities, units: _units, ...meta } = def;
        return stableStringify({
          ...meta,
          description: def.description ?? '',
          basePoint: def.basePoint,
          attDefs: def.attDefs ?? [],
          dynamicParams: def.dynamicParams ?? [],
          autoWipeout: Boolean(def.autoWipeout),
          // Match resolveDynamicInsertEntities (`Math.max(0, block.wipeoutPadding ?? 1)`) so omitted vs explicit 0 never collide!
          wipeoutPadding: Math.max(0, def.wipeoutPadding ?? 1),
          attrParamLinks: def.attrParamLinks ?? [],
          connectionPins: def.connectionPins ?? [],
          entities: entities.map(({ id: _id, ...rest }) => rest),
        });
      };
      const targetSig = blockSignature(block);
      const isMatchingDef = (existing: BlockDefinition | undefined) =>
        Boolean(existing && (existing.units === undefined || existing.units === block.units) && blockSignature(existing) === targetSig);
      let blockKey = block.name;
      if (doc.blocks[blockKey] && !isMatchingDef(doc.blocks[blockKey])) {
        let n = 2;
        while (doc.blocks[`${block.name}_${n}`] && !isMatchingDef(doc.blocks[`${block.name}_${n}`])) n++;
        blockKey = `${block.name}_${n}`;
      }
      const candidateDef: BlockDefinition = { ...block, name: blockKey };
      if (
        currentTab.beditSession &&
        (blockKey === currentTab.beditSession.blockName ||
          blockReferencesTarget({ ...doc.blocks, [blockKey]: candidateDef }, blockKey, currentTab.beditSession.blockName))
      ) {
        appendLogs([`SYMBOLS: Cannot place "${displayName}" inside "${currentTab.beditSession.blockName}" (circular block reference).`]);
        return;
      }
      // Defer block registration until the first actual stamp so Esc never leaks orphan blocks & Ctrl+Z undoes atomically!
      const pendingDef = doc.blocks[blockKey] ? undefined : candidateDef;
      if (workflowId) {
        pendingWorkflowDoneRef.current = { cmdName: 'PLACEBLOCK', workflowId };
      }
      const cur = activeCommandRef.current;
      setPlacingSymbol({ key: blockKey, label: displayName, sourceName: block.name });
      if (cur?.name === 'PLACEBLOCK' && (weldValues || cur.pendingText !== blockKey || Math.abs(cur.numbers?.[0] ?? 1) === scale)) {
        if (weldValues) {
          // A variant has its own definition. Keep the current rotation, mirror and scale,
          // and attach the dimensions to each new INSERT, never to an earlier copy.
          setActiveCommand({
            ...switchPlaceBlockSymbol(cur, blockKey, cur.numbers?.[0] ?? scale, pendingDef, rotDeg, cur.numbers?.[1]),
            fromSymbolLibrary: true, blockValues: { ask: false, values: weldValues },
          });
          return;
        }
        // Palette stays open: switch symbol without leaving placement
        setActiveCommand({ ...switchPlaceBlockSymbol(cur, blockKey, scale, pendingDef, rotDeg), fromSymbolLibrary: true });
        appendLogs([`SYMBOLS: Now placing "${displayName}" — keep clicking on the canvas (R rotate 90° · F flip · Esc/Enter done).`]);
        return;
      }
      setActiveCommand({ ...createPlaceBlockCommandState(blockKey, scale, scale, rotDeg, pendingDef), fromSymbolLibrary: true });
      appendLogs([`SYMBOLS: Click on the canvas to place "${displayName}" (live preview & OSNAP · R rotate 90° · F flip · Esc/Enter done).`]);
    },
    [doc.activeSpace, doc.activeTraceId, doc.blocks, currentTab.beditSession, appendLogs],
  );

  /**
   * Place a My Blocks entry (kept on this computer): its nested blocks and layers come along with the first stamp.
   * A name the drawing already has with other content asks Keep both (new name) or Replace, never overwrites silently.
   * `scaleX`/`scaleY` already include the unit conversion.
   */
  const handleStartPlaceEntry = useCallback(
    (entry: MyBlockEntry, scaleX: number, scaleY: number, rotDeg: number, workflowId?: UsageWorkflowId) => {
      if (doc.activeSpace !== 'model') {
        appendLogs(['SYMBOLS: Switch to Model Space before placing symbols on canvas.']);
        return;
      }
      if (doc.activeTraceId) {
        appendLogs(['TRACE mode active: exit Trace before placing new symbol block definitions.']);
        return;
      }
      const start = (choice: 'replace' | 'keep') => {
        const prep = prepareInsert(doc, entry, choice);
        const beditName = currentTab.beditSession?.blockName;
        if (beditName && (prep.rootName === beditName || blockReferencesTarget({ ...doc.blocks, ...prep.defs }, prep.rootName, beditName))) {
          appendLogs([`SYMBOLS: Cannot place "${entry.name}" inside "${beditName}" (circular block reference).`]);
          return;
        }
        const pendingDef = doc.blocks[prep.rootName] ? undefined : prep.defs[prep.rootName];
        const extras = {
          ...(Object.keys(prep.defs).length ? { pendingBlockDefs: prep.defs } : {}),
          ...(prep.layers.length ? { pendingLayers: prep.layers } : {}),
          fromSymbolLibrary: true,
        };
        if (workflowId) pendingWorkflowDoneRef.current = { cmdName: 'PLACEBLOCK', workflowId };
        setPlacingSymbol({ key: prep.rootName, label: entry.name, sourceName: entry.name });
        const cur = activeCommandRef.current;
        if (cur?.name === 'PLACEBLOCK') {
          setActiveCommand({ ...switchPlaceBlockSymbol(cur, prep.rootName, scaleX, pendingDef, rotDeg, scaleY), ...extras });
          appendLogs([`SYMBOLS: Now placing "${entry.name}" — keep clicking on the canvas (R rotate 90° · F flip · Esc/Enter done).`]);
          return;
        }
        setActiveCommand({ ...createPlaceBlockCommandState(prep.rootName, scaleX, scaleY, rotDeg, pendingDef), ...extras });
        appendLogs([`SYMBOLS: Click on the canvas to place "${entry.name}" (live preview & OSNAP · R rotate 90° · F flip · Esc/Enter done).`]);
      };
      const conflicts = insertConflicts(doc, entry);
      if (conflicts.length === 0) {
        start('keep');
        return;
      }
      setConfirmRequest({
        title: trUi('Block name already in this drawing', uiLang, 'tekstfejl'),
        message: trFmt('This drawing already has a different block called {names}.', { names: conflicts.map((n) => `“${n}”`).join(', ') }, uiLang, 'tekstfejl'),
        detail: trUi('Keep both places the block from My Blocks under a new name. Replace changes every copy of that block in this drawing.', uiLang, 'tekstfejl'),
        confirmLabel: trUi('Keep both', uiLang, 'tekstfejl'),
        secondaryLabel: trUi('Replace', uiLang),
        cancelLabel: trUi('Cancel', uiLang),
        onConfirm: () => start('keep'),
        onSecondary: () => start('replace'),
      });
    },
    [doc, currentTab.beditSession, appendLogs, uiLang],
  );
  const handleStartPlaceMyBlock = useCallback(
    (entryId: string, scaleX: number, scaleY: number, rotDeg: number, workflowId?: UsageWorkflowId) => {
      const entry = currentMyBlocks().find((e) => e.id === entryId);
      if (!entry) {
        appendLogs(['SYMBOLS: That block is no longer in My Blocks.']);
        return;
      }
      handleStartPlaceEntry(entry, scaleX, scaleY, rotDeg, workflowId);
    },
    [handleStartPlaceEntry, appendLogs],
  );

  /** Canvas-first annotation placement (TABLE / FIELD / TOLERANCE / DATALINK) with ghost preview + OSNAP. */
  const handleStartPlaceEntities = useCallback(
    (req: PlaceEntitiesRequest) => {
      if (doc.activeTraceId) {
        appendLogs([`TRACE mode active: exit Trace before placing ${req.noun ?? 'objects'}.`]);
        return;
      }
      if (doc.activeSpace !== 'model') {
        // The dialog stays open with its values; annotation is placed in Model Space.
        appendLogs([`${req.label}: Switch to the Model tab to place the ${req.noun ?? 'object'}, then open the dialog again (your values are kept).`]);
        return;
      }
      const next = createPlaceEntitiesCommandState(req);
      if (req.returnTo?.dialog === 'table') {
        pendingWorkflowDoneRef.current = { cmdName: next.name, workflowId: 'table' };
      }
      setActiveCommand(next);
      setDialog(null);
      appendLogs([next.prompt]);
    },
    [doc.activeTraceId, doc.activeSpace, appendLogs],
  );

  const handleStartSectionStylePick = useCallback(() => {
    const next = createVerbFirstPickState('SECTIONSTYLE', 'the closed areas to give a section style').nextState;
    if (!next) return;
    setActiveCommand(next);
    setDialog(null);
    setToolPanel(null);
    appendLogs([next.prompt]);
  }, [appendLogs]);

  // ZOOM P (zoom-meget-smaa-dele-01): the earlier model views of each tab. Every camera change is recorded; changes
  // in one quick gesture (wheel notches, a pan) count as one step, and each zoom command starts a new step.
  const viewHistoryRef = useRef(new Map<string, { stack: CameraState[]; last: CameraState | null; at: number }>());
  const viewStepRef = useRef(false);
  const restoringViewRef = useRef<CameraState | null>(null);
  useEffect(() => {
    const cam = doc.camera;
    const history = viewHistoryRef.current.get(currentTab.tabId) ?? { stack: [], last: null, at: 0 };
    viewHistoryRef.current.set(currentTab.tabId, history);
    const prev = history.last;
    history.last = cam;
    if (!prev || sameCamera(prev, cam)) return;
    const now = Date.now();
    if (restoringViewRef.current && sameCamera(restoringViewRef.current, cam)) {
      restoringViewRef.current = null;
      history.at = 0;
      return;
    }
    if (viewStepRef.current || now - history.at > VIEW_GESTURE_MS) {
      history.stack.push(prev);
      if (history.stack.length > VIEW_HISTORY_MAX) history.stack.shift();
    }
    viewStepRef.current = false;
    history.at = now;
  }, [currentTab.tabId, doc.camera]);

  // Far from 0,0 the numbers set how close the view can come (viewLimits.ts): say so when a zoom stops there.
  // One line per gesture: wheel notches against the limit do not repeat it.
  const lastViewLimitLineRef = useRef(0);
  const handleViewLimit = useCallback(() => {
    const now = Date.now();
    if (now - lastViewLimitLineRef.current < 3000) return;
    lastViewLimitLineRef.current = now;
    appendLogs(['ZOOM: Zoomed as close as the coordinates allow this far from 0,0. To zoom further, move the drawing nearer to 0,0.']);
  }, [appendLogs]);

  const handleZoomExtents = useCallback(() => {
    viewStepRef.current = true;
    setZoomSignal((prev) => ({ id: (prev?.id ?? 0) + 1, kind: 'extents' }));
  }, []);
  const handleZoomWindow = useCallback((
    p1: Point2D,
    p2: Point2D,
    options?: { onlyIfClipped?: boolean; onFrame?: (camera: CameraState) => void; sheetMm?: boolean },
  ) => {
    viewStepRef.current = true;
    setZoomSignal((prev) => ({ id: (prev?.id ?? 0) + 1, kind: 'window', p1, p2, ...options }));
  }, []);
  const handleZoomPrevious = useCallback(() => {
    const history = viewHistoryRef.current.get(currentTab.tabId);
    let prev = history?.stack.pop();
    while (prev && sameCamera(prev, doc.camera)) prev = history?.stack.pop();
    if (!prev || doc.activeSpace !== 'model') {
      appendLogs(['ZOOM: No previous view.']);
      return;
    }
    restoringViewRef.current = prev;
    const target = prev;
    commitDocChange((d) => ({ ...d, camera: target }), false);
    appendLogs(['Zoomed to the previous view.']);
  }, [currentTab.tabId, doc.camera, doc.activeSpace, appendLogs, commitDocChange]);

  /** After a script/macro run: if new objects lie outside the current view, zoom out to show them too. */
  const handleRevealEntities = useCallback(
    (resultDoc: CadDocument, ids: string[]) => {
      const canvas = canvasRef.current;
      if (!canvas || ids.length === 0) return;
      // Only the single model view maps the canvas 1:1 to world space; layouts and tiled panes keep their view.
      if (resultDoc.activeSpace !== 'model' || (resultDoc.tiledVports && resultDoc.tiledVports !== 'single')) return;
      const wanted = new Set(ids);
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const e of resultDoc.entities) {
        if (!wanted.has(e.id)) continue;
        const b = entityBBoxForReveal(e, resultDoc);
        if (!Number.isFinite(b.minX) || !Number.isFinite(b.maxX)) continue;
        minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY);
        maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
      }
      if (!Number.isFinite(minX)) return;
      const cam = resultDoc.camera;
      const w = canvas.clientWidth || canvas.width;
      const h = canvas.clientHeight || canvas.height;
      const halfW = w / 2 / cam.zoom, halfH = h / 2 / cam.zoom;
      const view = { minX: cam.x - halfW, maxX: cam.x + halfW, minY: cam.y - halfH, maxY: cam.y + halfH };
      if (minX >= view.minX && maxX <= view.maxX && minY >= view.minY && maxY <= view.maxY) return;
      const ux0 = Math.min(minX, view.minX), uy0 = Math.min(minY, view.minY);
      const ux1 = Math.max(maxX, view.maxX), uy1 = Math.max(maxY, view.maxY);
      const padX = (ux1 - ux0) * 0.04, padY = (uy1 - uy0) * 0.04;
      handleZoomWindow({ x: ux0 - padX, y: uy0 - padY }, { x: ux1 + padX, y: uy1 + padY });
    },
    [handleZoomWindow],
  );

  const handleZoomFactor = useCallback(
    (factor: number) => {
      viewStepRef.current = true;
      if (doc.activeSpace === 'model' && factor > 1 && clampModelZoom(doc.camera.zoom * factor, doc.camera) < doc.camera.zoom * factor) handleViewLimit();
      commitDocChange(
        (d) => ({ ...d, camera: { ...d.camera, zoom: clampModelZoom(d.camera.zoom * factor, d.camera) } }),
        false,
      );
    },
    [commitDocChange, doc.activeSpace, doc.camera, handleViewLimit],
  );

  // Exporters (during BEDIT, always serialize savedDoc so the main drawing is never corrupted —
  // even when triggered via scripted `(command "SAVE")` / `.scr SAVE` / `DXFOUT` / `DWGOUT` / `SVGOUT`!)
  const exportableDoc = currentTab.beditSession ? currentTab.beditSession.savedDoc : doc;
  const captureCanvasPngForFeedback = useCallback(() => canvasRef.current?.toDataURL('image/png') ?? null, []);

  const updateUndoMeta = useCallback(
    (undoMeta: { undoGroupStarts?: number[]; undoMarks?: number[]; undoControl?: UndoControlMode; undoAuto?: boolean }) => {
      mutateTab((tab) => {
        if (tab.beditSession) {
          return {
            ...tab,
            beditSession: {
              ...tab.beditSession,
              ...(undoMeta.undoGroupStarts ? { undoGroupStarts: undoMeta.undoGroupStarts } : {}),
              ...(undoMeta.undoMarks ? { undoMarks: undoMeta.undoMarks } : {}),
              ...(undoMeta.undoControl ? { undoControl: undoMeta.undoControl } : {}),
              ...(undoMeta.undoAuto !== undefined ? { undoAuto: undoMeta.undoAuto } : {}),
            },
          };
        }
        return {
          ...tab,
          ...(undoMeta.undoGroupStarts ? { undoGroupStarts: undoMeta.undoGroupStarts } : {}),
          ...(undoMeta.undoMarks ? { undoMarks: undoMeta.undoMarks } : {}),
          ...(undoMeta.undoControl ? { undoControl: undoMeta.undoControl } : {}),
          ...(undoMeta.undoAuto !== undefined ? { undoAuto: undoMeta.undoAuto } : {}),
        };
      });
    },
    [mutateTab],
  );

  const applyScriptHistoryResult = useCallback(
    (
      rawNextDoc: CadDocument,
      nextUndo: CadDocument[],
      nextRedo: CadDocument[],
      undoMeta?: { undoGroupStarts?: number[]; undoMarks?: number[]; undoControl?: UndoControlMode; undoAuto?: boolean },
      onOutcome?: (applied: boolean, rejected?: boolean) => void,
      undoLabel = 'Run Script',
    ) => {
      mutateTab((tab) => {
        const docChanged = rawNextDoc !== tab.doc;
        if (tab.beditSession) {
          const prevSnaps = new Set<object>(tab.beditSession.undoStack);
          const nextControl = undoMeta?.undoControl ?? tab.beditSession.undoControl;
          const nextAuto = undoMeta?.undoAuto ?? tab.beditSession.undoAuto;
          const rawGroups = undoMeta?.undoGroupStarts ?? tab.beditSession.undoGroupStarts;
          const rawMarks = undoMeta?.undoMarks ?? tab.beditSession.undoMarks;
          const capped = capUndoStackState(nextUndo, nextControl, rawGroups, rawMarks);
          for (const snap of capped.undoStack) {
            if (!prevSnaps.has(snap) && !undoStepName(snap)) nameUndoStep(snap, undoLabel);
          }
          const trimmedRedo = nextControl === 'NONE' ? [] : capRedoStack(nextRedo);
          return {
            ...tab,
            doc: rawNextDoc,
            editRevision: docChanged ? tab.editRevision + 1 : tab.editRevision,
            beditSession: {
              ...tab.beditSession,
              undoStack: capped.undoStack,
              redoStack: trimmedRedo,
              undoGroupStarts: capped.undoGroupStarts,
              undoMarks: capped.undoMarks,
              undoControl: nextControl,
              undoAuto: nextAuto,
              dirty: docChanged ? true : tab.beditSession.dirty,
            },
            selectedIds: docChanged ? new Set() : tab.selectedIds,
          };
        }
        // Script/AutoLISP steps already ran finalizeScriptDocMutation per command and UNDO/REDO restores exact
        // historical snapshots — do not re-prune or re-solve against the aggregate pre-script -> post-script delta!
        let nextDoc = rawNextDoc;
        if (docChanged && !nextDoc.activeTraceId) {
          nextDoc = syncDocumentTables(nextDoc);
        }
        const prevSnaps = new Set<object>(tab.undoStack);
        const nextControl = undoMeta?.undoControl ?? tab.undoControl;
        const nextAuto = undoMeta?.undoAuto ?? tab.undoAuto;
        const rawGroups = undoMeta?.undoGroupStarts ?? tab.undoGroupStarts;
        const rawMarks = undoMeta?.undoMarks ?? tab.undoMarks;
        const capped = capUndoStackState(nextUndo, nextControl, rawGroups, rawMarks);
        for (const snap of capped.undoStack) {
          if (!prevSnaps.has(snap) && !undoStepName(snap)) nameUndoStep(snap, undoLabel);
        }
        const trimmedRedo = nextControl === 'NONE' ? [] : capRedoStack(nextRedo);
        return {
          ...tab,
          doc: nextDoc,
          undoStack: capped.undoStack,
          redoStack: trimmedRedo,
          undoGroupStarts: capped.undoGroupStarts,
          undoMarks: capped.undoMarks,
          undoControl: nextControl,
          undoAuto: nextAuto,
          dirty: docChanged ? true : tab.dirty,
          editRevision: docChanged ? tab.editRevision + 1 : tab.editRevision,
          selectedIds: docChanged ? new Set() : tab.selectedIds,
        };
      });
      onOutcome?.(true, false);
    },
    [mutateTab],
  );

  const applyInteractiveUndoOption = useCallback(
    (optRaw: string, opt2Raw?: string) => {
      const opt = optRaw.trim().toUpperCase().replace(/^[_.]*/, '');
      const opt2 = opt2Raw?.trim().toUpperCase().replace(/^[_.]*/, '');
      if (!opt) {
        handleUndo();
        return;
      }
      if (/^[+-]?\d+$/.test(opt)) {
        const rawCount = Number(opt);
        const count = Math.trunc(rawCount);
        if (!Number.isSafeInteger(rawCount) || !Number.isSafeInteger(count) || count <= 0) {
          appendLogs([`> UNDO ${optRaw}`, `UNDO: Expected positive integer step count, got "${optRaw}".`]);
          return;
        }
        let undoneCount = 0;
        let blockedTrace = false;
        mutateTab((tab) => {
          // Reset on each updater invocation so React StrictMode double-invocations never double-count!
          undoneCount = 0;
          blockedTrace = false;
          let cur = tab;
          for (let k = 0; k < count; k++) {
            const applied = applyUndoOnTab(cur);
            if (applied.outcome === 'blocked_trace') {
              blockedTrace = true;
              break;
            }
            if (applied.outcome === 'empty') break;
            cur = applied.tab;
            undoneCount++;
          }
          return cur;
        });
        queueMicrotask(() => {
          if (blockedTrace) {
            appendLogs([`> UNDO ${count}`, 'TRACE mode active: base drawing is protected (read-only). Exit Trace to undo base-model edits.']);
          } else if (undoneCount === 0) {
            appendLogs([`> UNDO ${count}`, nothingToUndoLine()]);
          } else {
            appendLogs([`> UNDO ${count}`, `UNDO: Reverted ${undoneCount} ${undoneCount === 1 ? 'operation' : 'operations'}.`]);
          }
        });
        return;
      }
      if (opt === 'BE' || opt === 'BEGIN' || opt === 'G' || opt === 'GROUP') {
        let disabled = false;
        mutateTab((tab) => {
          disabled = false;
          if (tab.beditSession) {
            if (tab.beditSession.undoControl === 'NONE') {
              disabled = true;
              return tab;
            }
            return {
              ...tab,
              beditSession: {
                ...tab.beditSession,
                undoGroupStarts: [...tab.beditSession.undoGroupStarts, tab.beditSession.undoStack.length],
              },
            };
          }
          if (tab.undoControl === 'NONE') {
            disabled = true;
            return tab;
          }
          return { ...tab, undoGroupStarts: [...tab.undoGroupStarts, tab.undoStack.length] };
        });
        queueMicrotask(() => {
          appendLogs([`> UNDO ${opt}`, disabled ? 'UNDO Group is disabled while UNDO Control is NONE.' : 'UNDO Group started.']);
        });
        return;
      }
      if (opt === 'E' || opt === 'END') {
        let hadOpenGroup = false;
        mutateTab((tab) => {
          hadOpenGroup = false;
          if (tab.beditSession) {
            const starts = [...tab.beditSession.undoGroupStarts];
            if (starts.length === 0) return tab;
            hadOpenGroup = true;
            const startLen = starts.pop()!;
            const collapsed =
              tab.beditSession.undoStack.length > startLen + 1
                ? tab.beditSession.undoStack.slice(0, startLen + 1)
                : tab.beditSession.undoStack;
            const capped = capUndoStackState(
              collapsed,
              tab.beditSession.undoControl,
              shiftAndPruneUndoIndices(starts, 0, collapsed.length),
              shiftAndPruneUndoIndices(tab.beditSession.undoMarks, 0, collapsed.length),
            );
            return {
              ...tab,
              beditSession: {
                ...tab.beditSession,
                undoStack: capped.undoStack,
                undoGroupStarts: capped.undoGroupStarts,
                undoMarks: capped.undoMarks,
              },
            };
          }
          const starts = [...tab.undoGroupStarts];
          if (starts.length === 0) return tab;
          hadOpenGroup = true;
          const startLen = starts.pop()!;
          const collapsed =
            tab.undoStack.length > startLen + 1
              ? tab.undoStack.slice(0, startLen + 1)
              : tab.undoStack;
          const capped = capUndoStackState(
            collapsed,
            tab.undoControl,
            shiftAndPruneUndoIndices(starts, 0, collapsed.length),
            shiftAndPruneUndoIndices(tab.undoMarks, 0, collapsed.length),
          );
          return {
            ...tab,
            undoStack: capped.undoStack,
            undoGroupStarts: capped.undoGroupStarts,
            undoMarks: capped.undoMarks,
          };
        });
        queueMicrotask(() => {
          appendLogs([`> UNDO ${opt}`, hadOpenGroup ? 'UNDO Group ended.' : 'UNDO End: No active UNDO group to end.']);
        });
        return;
      }
      if (opt === 'M' || opt === 'MARK') {
        let disabled = false;
        mutateTab((tab) => {
          disabled = false;
          if (tab.beditSession) {
            if (tab.beditSession.undoControl === 'NONE') {
              disabled = true;
              return tab;
            }
            return {
              ...tab,
              beditSession: {
                ...tab.beditSession,
                undoMarks: [...tab.beditSession.undoMarks, tab.beditSession.undoStack.length],
              },
            };
          }
          if (tab.undoControl === 'NONE') {
            disabled = true;
            return tab;
          }
          return { ...tab, undoMarks: [...tab.undoMarks, tab.undoStack.length] };
        });
        queueMicrotask(() => {
          appendLogs([`> UNDO ${opt}`, disabled ? 'UNDO Mark is disabled while UNDO Control is NONE.' : 'UNDO Mark placed.']);
        });
        return;
      }
      if (opt === 'B' || opt === 'BACK') {
        let undoneCount = 0;
        let blockedTrace = false;
        let hadMark = false;
        mutateTab((tab) => {
          undoneCount = 0;
          blockedTrace = false;
          hadMark = false;
          const marks = tab.beditSession ? [...tab.beditSession.undoMarks] : [...tab.undoMarks];
          const targetLen = marks.length > 0 ? ((hadMark = true), marks.pop()!) : 0;
          let cur: DocTabState = tab.beditSession
            ? { ...tab, beditSession: { ...tab.beditSession, undoMarks: marks } }
            : { ...tab, undoMarks: marks };
          while ((cur.beditSession ? cur.beditSession.undoStack.length : cur.undoStack.length) > targetLen) {
            const applied = applyUndoOnTab(cur);
            if (applied.outcome === 'blocked_trace') {
              blockedTrace = true;
              break;
            }
            if (applied.outcome === 'empty') break;
            cur = applied.tab;
            undoneCount++;
          }
          return cur;
        });
        queueMicrotask(() => {
          if (blockedTrace) {
            appendLogs([`> UNDO ${opt}`, 'TRACE mode active: base drawing is protected (read-only). Exit Trace to undo base-model edits.']);
          } else if (undoneCount === 0) {
            appendLogs([`> UNDO ${opt}`, hadMark ? 'UNDO Back: Already at mark.' : nothingToUndoLine()]);
          } else {
            appendLogs([`> UNDO ${opt}`, `UNDO Back: Reverted ${undoneCount} ${undoneCount === 1 ? 'operation' : 'operations'}${hadMark ? ' to mark' : ' (no mark set — reverted to start of history)'}.`]);
          }
        });
        return;
      }
      if (opt === 'C' || opt === 'CONTROL') {
        const mode: UndoControlMode = opt2 === 'NONE' || opt2 === 'ONE' || opt2 === 'ALL' ? opt2 : 'ALL';
        if (opt2 && opt2 !== 'NONE' && opt2 !== 'ONE' && opt2 !== 'ALL') {
          appendLogs([`> UNDO C ${opt2Raw}`, `UNDO Control: Unrecognized mode "${opt2Raw}". Use ALL, ONE, or NONE.`]);
          return;
        }
        mutateTab((tab) => {
          if (tab.beditSession) {
            const bs = tab.beditSession;
            const dropped = mode === 'ONE' ? Math.max(0, bs.undoStack.length - 1) : 0;
            const nextStack = mode === 'NONE' ? [] : mode === 'ONE' ? bs.undoStack.slice(-1) : bs.undoStack;
            return {
              ...tab,
              beditSession: {
                ...bs,
                undoControl: mode,
                undoStack: nextStack,
                redoStack: mode === 'NONE' ? [] : bs.redoStack,
                undoGroupStarts: mode === 'NONE' ? [] : shiftAndPruneUndoIndices(bs.undoGroupStarts, dropped, nextStack.length),
                undoMarks: mode === 'NONE' ? [] : shiftAndPruneUndoIndices(bs.undoMarks, dropped, nextStack.length),
              },
            };
          }
          const dropped = mode === 'ONE' ? Math.max(0, tab.undoStack.length - 1) : 0;
          const nextStack = mode === 'NONE' ? [] : mode === 'ONE' ? tab.undoStack.slice(-1) : tab.undoStack;
          return {
            ...tab,
            undoControl: mode,
            undoStack: nextStack,
            redoStack: mode === 'NONE' ? [] : tab.redoStack,
            undoGroupStarts: mode === 'NONE' ? [] : shiftAndPruneUndoIndices(tab.undoGroupStarts, dropped, nextStack.length),
            undoMarks: mode === 'NONE' ? [] : shiftAndPruneUndoIndices(tab.undoMarks, dropped, nextStack.length),
          };
        });
        appendLogs([`> UNDO CONTROL ${mode}`, `UNDO Control set to ${mode}.`]);
        return;
      }
      if (opt === 'A' || opt === 'AUTO') {
        const mode = opt2 === 'OFF' ? 'OFF' : 'ON';
        if (opt2 && opt2 !== 'ON' && opt2 !== 'OFF') {
          appendLogs([`> UNDO A ${opt2Raw}`, `UNDO Auto: Unrecognized mode "${opt2Raw}". Use ON or OFF.`]);
          return;
        }
        const autoVal = mode === 'ON';
        mutateTab((tab) =>
          tab.beditSession
            ? { ...tab, beditSession: { ...tab.beditSession, undoAuto: autoVal } }
            : { ...tab, undoAuto: autoVal },
        );
        appendLogs([`> UNDO AUTO ${mode}`, `UNDO Auto set to ${mode}.`]);
        return;
      }
      appendLogs([`> UNDO ${optRaw}`, `UNDO: Unrecognized option "${optRaw}".`]);
    },
    [handleUndo, mutateTab, appendLogs],
  );

  const handleNewBlankDrawing = useCallback(
    (units?: CadUnit) => {
      const targetUnits = units ?? defaults.units;
      const name = untitledTabName(tabsRef.current, uiLang);
      const blankDoc = createBlankDocument(name, targetUnits);
      const fileName = formatDrawingFileName(blankDoc.name, defaultDrawingFormat);
      const nextTabs = [...tabsRef.current, makeNewDrawingTab(blankDoc, fileName)];
      tabsRef.current = nextTabs;
      setTabs(nextTabs);
      setActiveTabIdx(nextTabs.length - 1);
      clearAllCommands();
      appendLogs([
        `NEW: Opened blank ${defaultDrawingFormat.toUpperCase()} drawing "${fileName}" (${targetUnits}).`,
      ]);
    },
    [defaultDrawingFormat, defaults.units, clearAllCommands, appendLogs, uiLang],
  );

  const handleUpdateDefaultDrawingFormat = useCallback(
    (nextFormat: DefaultDrawingFormat) => {
      const saved = writeDefaultDrawingFormat(nextFormat);
      setDefaultDrawingFormat(saved);
      mutateTab((tab) => {
        if (
          tab.newDrawing && !tab.dirty &&
          tab.doc.entities.length === 0 &&
          isUntitledDrawingName(tab.doc.name) &&
          (!tab.sourceFileName || isUntitledDrawingName(tab.sourceFileName, ['dwg', 'dxf', 'f2d']))
        ) {
          return { ...tab, sourceFileName: formatDrawingFileName(tab.doc.name, saved) };
        }
        return tab;
      });
      appendLogs([`Settings: Default new drawing file type set to .${saved} (${saved.toUpperCase()}).`]);
    },
    [mutateTab, appendLogs],
  );

  const handleUpdateShowPreviewFeatures = useCallback(
    (enabled: boolean) => {
      const saved = writeShowPreviewFeatures(enabled);
      setShowPreviewFeatures(saved);
      // Keep canonical events in history so a later language switch updates them too.
      appendLogs([saved
        ? 'Settings: Preview / Experimental Features ENABLED.'
        : 'Settings: Preview / Experimental Features DISABLED (showing verified Core 2D Drafting UI only).']);
    },
    [appendLogs],
  );

  const handleUpdateHiddenRibbonTabs = useCallback(
    (nextHidden: RibbonTabId[]) => {
      const saved = writeHiddenRibbonTabs(nextHidden);
      setHiddenRibbonTabs(saved);
      if (saved.length === 0) {
        appendLogs([
          trBi("Top Menu: All Ribbon tabs shown.", "Topmenu: Alle værktøjsfaner vises.", uiLang),
        ]);
      } else {
        const names = saved.map((t) => getRibbonTabLabel(t, uiLang)).join(', ');
        appendLogs([
          trFmt("Top Menu: Hidden tabs ({v0}). All commands remain available in the Command Line.", { v0: names }, uiLang),
        ]);
      }
    },
    [appendLogs, uiLang],
  );

  const handleUpdateCommandLearningHints = useCallback(
    (enabled: boolean) => {
      const saved = writeCommandLearningHints(enabled);
      setCommandLearningHints(saved);
      setCommandLearningEnabled(saved);
      appendLogs([
        saved
          ? 'Settings: Command & Ribbon Learning Hints ENABLED.'
          : 'Settings: Command & Ribbon Learning Hints DISABLED.',
      ]);
    },
    [appendLogs],
  );

  const commaChoiceLabel = useCallback(
    (mode: TypedCommaMode) => trUi(mode === 'decimal' ? 'Decimal mark (12,5)' : 'Separates x and y (as in most CAD programs)', uiLang),
    [uiLang],
  );
  const handleUpdateCommandComma = useCallback(
    (mode: TypedCommaMode) => {
      setCommandComma(writeCommandCommaMode(mode));
      appendLogs([trFmt('Settings: Comma on the command line — {v0}.', { v0: commaChoiceLabel(mode) }, uiLang)]);
    },
    [appendLogs, commaChoiceLabel, uiLang],
  );

  const handleUpdateAcademyMode = useCallback(
    (enabled: boolean) => {
      const saved = writeAcademyMode(enabled);
      setAcademyMode(saved);
      if (saved) {
        const cmd = activeCommandRef.current?.name;
        if (cmd && !isAcademyIgnoredCommand(cmd)) {
          setAcademyPanel({ cmd, film: pickAcademyFilm(cmd, showPreviewFeatures, uiLang) });
        }
        // Turning Academy on shows the open panel once (except in "manually"), so the user sees what it does.
        academyPopOutPendingRef.current = false;
        setAcademyCollapsed(academyCollapsedAtStart(academyViewRef.current, readAcademyManualCollapsed(), true));
        recordUsageAcademy('on');
      }
      appendLogs([
        saved
          ? trBi(
              'Academy Mode ON: start a command (for example LINE) to see its short video on the right. Turn it off in View → Academy.',
              'Academy Mode TIL: start en kommando (fx LINE) for at se dens korte film til højre. Slå den fra under Visning → Academy.',
              uiLang,
            )
          : trBi('Academy Mode OFF. Turn it on again in View → Academy.', 'Academy Mode FRA. Slå den til igen under Visning → Academy.', uiLang),
      ]);
    },
    [appendLogs, showPreviewFeatures, uiLang],
  );
  // Quick Bar (Preview, quick_band): shown or hidden with one click; the choice is remembered on this computer.
  const quickBandPrefs = useSyncExternalStore(subscribeQuickBand, getQuickBandPrefs, getQuickBandPrefs);
  const quickBandOn = isFeatureEnabled('quick_band', showPreviewFeatures);
  const quickBandShown = quickBandOn && quickBandPrefs.visible;
  const quickBandOnRef = useRef(quickBandOn);
  quickBandOnRef.current = quickBandOn;
  const setQuickBandShown = useCallback(
    (visible: boolean) => {
      setQuickBandVisible(visible);
      // Hidden: point at the way back (View › Quick Bar), not only in the history (User Test r1).
      if (!visible) triggerCliRibbonSpotlight(QUICK_BAND_COMMAND);
      appendLogs([
        visible
          ? 'Quick Bar shown below the Ribbon. Hide it with the arrow at its right end or in View → Quick Bar.'
          : 'Quick Bar hidden. Show it again in View → Quick Bar.',
      ]);
    },
    [appendLogs, uiLang],
  );
  const hideQuickBand = useCallback(() => setQuickBandShown(false), [setQuickBandShown]);
  const toggleQuickBandRef = useRef<() => void>(() => {});
  toggleQuickBandRef.current = () => {
    if (!quickBandOn) {
      appendLogs([
        'QUICKBAR: The Quick Bar is a Preview feature. Turn on Settings → Show Preview / Experimental Features first.',
      ]);
      return;
    }
    setQuickBandShown(!quickBandPrefs.visible);
  };
  const quickBandIsVisible = useCallback((cmd: string) => isCommandVisibleInUi(cmd, showPreviewFeatures), [showPreviewFeatures]);
  const handleQuickBandSuggestions = useCallback(
    (on: boolean) => {
      setQuickBandSuggestions(on);
      appendLogs([
        on
          ? 'Quick Bar: Suggested next is shown.'
          : 'Quick Bar: Suggested next is off. Turn it on again in the Quick Bar’s ⋯ menu or in Settings.',
      ]);
    },
    [appendLogs, uiLang],
  );
  const handleClearQuickBandHistory = useCallback(() => {
    clearQuickBandHistory();
    appendLogs(['Quick Bar: history cleared on this computer.']);
  }, [appendLogs, uiLang]);
  const toggleAcademyModeRef = useRef<() => void>(() => {});
  toggleAcademyModeRef.current = () => {
    handleUpdateAcademyMode(!academyMode);
  };
  /** Called for every accepted command start (Ribbon, command line, menu): shows its guide or the neutral empty state. */
  const showAcademyFilmRef = useRef<(cmd: string) => void>(() => {});
  showAcademyFilmRef.current = (cmd: string) => {
    if (!academyActiveRef.current || isAcademyIgnoredCommand(cmd)) return;
    const film = pickAcademyFilm(cmd, showPreviewFeatures, uiLang);
    setAcademyPanel((prev) => {
      if (prev && prev.cmd === cmd && prev.film?.slug === film?.slug && prev.film?.title === film?.title) return prev;
      return { cmd, film };
    });
    const nextCollapsed = academyCollapsedAfterCommand(academyViewRef.current, film !== null, academyCollapsedRef.current);
    if (nextCollapsed) {
      academyPopOutPendingRef.current = false;
      if (!academyCollapsedRef.current) setAcademyCollapsed(true);
    } else if (academyCollapsedRef.current) {
      academyPopOutPendingRef.current = true;
      tryAcademyPopOutRef.current();
    }
  };
  /**
   * Academy for buttons that act without the command line (Ribbon and File menu export, the status-bar OSNAP
   * button, F3): the same film as the typed command. A toggle inside a running command keeps that command's film,
   * as a transparent 'OSNAP does.
   */
  const showAcademyFilmForButtonRef = useRef<(cmd: string) => void>(() => {});
  showAcademyFilmForButtonRef.current = (cmd: string) => {
    if (TRANSPARENT_COMMANDS.has(cmd) && activeCommandRef.current) return;
    showAcademyFilmRef.current(cmd);
  };
  const handleRibbonToolButton = useCallback(
    (cmd: string) => showAcademyFilmForButtonRef.current(resolveCommandName(cmd) ?? cmd),
    [],
  );
  /** Pops the waiting panel out, unless that would cover the pointer or a click in progress (then it waits). */
  const academyRestTimer = useRef<number | undefined>(undefined);
  const tryAcademyPopOutRef = useRef<(rested?: boolean) => void>(() => {});
  tryAcademyPopOutRef.current = (rested = false) => {
    window.clearTimeout(academyRestTimer.current);
    if (!academyPopOutPendingRef.current) return;
    if (!academyActiveRef.current || !academyCollapsedRef.current) {
      academyPopOutPendingRef.current = false;
      return;
    }
    const dock = document.querySelector<HTMLElement>('.cad-workspace > .academy-dock')?.getBoundingClientRect() ?? null;
    const vw = window.innerWidth;
    const openWidth = academyWidthRef.current !== null
      ? clampAcademyPanelWidth(academyWidthRef.current, vw)
      : vw >= 1700 ? 256 : vw <= 720 ? 176 : 232;
    // Panels docked between the drawing and the strip slide left as it opens: guard from the drawing's edge.
    let canvasRight: number | null = null;
    document.querySelectorAll<HTMLElement>('.cad-workspace .cad-viewport').forEach((el) => {
      const right = el.getBoundingClientRect().right;
      if (canvasRight === null || right > canvasRight) canvasRight = right;
    });
    const pointer = academyPointerRef.current;
    // Do not open across a moving pointer. If the user pauses on the Ribbon to watch, recheck clearance.
    if (!rested && dock && pointer && !pointer.outside && !pointer.buttons && pointer.y < dock.top) {
      academyRestTimer.current = window.setTimeout(() => tryAcademyPopOutRef.current(true), 250);
      return;
    }
    if (academyPopOutWouldCover(pointer, dock, openWidth, canvasRight, rested)) return;
    academyPopOutPendingRef.current = false;
    academyCollapsedRef.current = false;
    setAcademyCollapsed(false);
    recordUsageAcademy('popout');
  };
  useEffect(() => {
    if (!academyActive) return;
    const track = (e: PointerEvent) => {
      academyPointerRef.current = { x: e.clientX, y: e.clientY, buttons: e.type === 'pointerup' ? 0 : e.buttons };
      if (academyPopOutPendingRef.current) tryAcademyPopOutRef.current();
    };
    const leave = (e: MouseEvent) => {
      if (e.relatedTarget) return;
      // The pointer left the window. It may come back anywhere, so a waiting panel keeps waiting.
      academyPointerRef.current = { x: e.clientX, y: e.clientY, buttons: 0, outside: true };
      if (academyPopOutPendingRef.current) tryAcademyPopOutRef.current();
    };
    const opts: AddEventListenerOptions = { capture: true, passive: true };
    window.addEventListener('pointermove', track, opts);
    window.addEventListener('pointerdown', track, opts);
    window.addEventListener('pointerup', track, opts);
    window.addEventListener('mouseout', leave, opts);
    return () => {
      window.clearTimeout(academyRestTimer.current);
      window.removeEventListener('pointermove', track, opts);
      window.removeEventListener('pointerdown', track, opts);
      window.removeEventListener('pointerup', track, opts);
      window.removeEventListener('mouseout', leave, opts);
    };
  }, [academyActive]);
  const toggleAcademyCollapsed = useCallback(() => {
    academyPopOutPendingRef.current = false;
    const next = !academyCollapsedRef.current;
    if (academyViewRef.current === 'manual') writeAcademyPanelCollapsed(next);
    if (!next) recordUsageAcademy('open');
    academyCollapsedRef.current = next;
    setAcademyCollapsed(next);
  }, []);
  const changeAcademyView = useCallback((view: AcademyView) => {
    const saved = writeAcademyView(view);
    academyViewRef.current = saved;
    setAcademyView(saved);
    academyPopOutPendingRef.current = false;
    // The choice is made in the open panel; it stays open, and "manually" remembers that.
    if (saved === 'manual') writeAcademyPanelCollapsed(academyCollapsedRef.current);
    if (saved === 'always') {
      academyCollapsedRef.current = false;
      setAcademyCollapsed(false);
    }
    recordUsageAcademy(saved);
  }, []);
  const resizeAcademyPanel = useCallback((width: number, commit: boolean) => {
    const next = clampAcademyPanelWidth(width, window.innerWidth);
    setAcademyWidth(next);
    if (commit) writeAcademyPanelWidth(next);
  }, []);
  const academyPlayed = useCallback((how: HelpVideoOpenResult) => {
    if (how === 'failed') return;
    recordUsageAcademy('play');
    if (how !== 'window') recordUsageAcademy('fallback');
  }, []);
  // ✕, Esc and View → Academy share one state (User Test R2-S2, beta.37): closing the column turns Academy Mode
  // off, so the button no longer looks pressed and its next click opens the column again.
  const closeAcademyPanelRef = useRef<() => void>(() => {});
  closeAcademyPanelRef.current = () => handleUpdateAcademyMode(false);
  const closeAcademyPanel = useCallback(() => closeAcademyPanelRef.current(), []);

  const fetchFileAssociations = useCallback(async (): Promise<FileAssociationStatusResponse | null> => {
    setFileAssocLoading(true);
    try {
      const tauriInvoke = getTauriInvoke();
      if (tauriInvoke) {
        const raw = await tauriInvoke('get_file_association_status');
        const parsed = normalizeFileAssociationStatus(raw);
        setFileAssocStatus(parsed);
        return parsed;
      }
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? window.setTimeout(() => ctrl.abort(), 2000) : null;
      try {
        const res = await fetch('/__file-associations', {
          cache: 'no-store',
          signal: ctrl?.signal,
        });
        if (!res.ok) {
          const fallback: FileAssociationStatusResponse = { supported: false, items: [] };
          setFileAssocStatus(fallback);
          return fallback;
        }
        const ct = res.headers.get('content-type') || '';
        if (!ct.toLowerCase().includes('application/json')) {
          const fallback: FileAssociationStatusResponse = { supported: false, items: [] };
          setFileAssocStatus(fallback);
          return fallback;
        }
        const parsed = normalizeFileAssociationStatus(await res.json());
        setFileAssocStatus(parsed);
        notifyLoopbackLauncherAvailable(parsed.updateCheckSupported ?? parsed.supported);
        return parsed;
      } finally {
        if (timer !== null) window.clearTimeout(timer);
      }
    } catch {
      const fallback: FileAssociationStatusResponse = { supported: false, items: [] };
      setFileAssocStatus(fallback);
      return fallback;
    } finally {
      setFileAssocLoading(false);
    }
  }, []);

  const applyFileAssociations = useCallback(
    async (
      extensions: CadAssociationExt[],
      openWindowsSettingsOnLock = true,
    ): Promise<FileAssociationStatusResponse | null> => {
      setFileAssocBusy(true);
      setFileAssocMessage(null);
      try {
        const tauriInvoke = getTauriInvoke();
        let rawPayload: unknown;
        if (tauriInvoke) {
          rawPayload = await tauriInvoke('set_file_associations', {
            extensions,
            openWindowsSettingsOnLock,
          });
        } else {
          const res = await fetch('/__file-associations', {
            method: 'POST',
            cache: 'no-store',
            headers: {
              'Content-Type': 'application/json',
              'X-Free2dCad-Action': '1',
            },
            body: JSON.stringify({ extensions, openWindowsSettingsOnLock }),
          });
          if (!res.ok) {
            const errText = await res.text().catch(() => res.statusText);
            const msg = `Could not update file associations (${res.status}): ${errText}`;
            setFileAssocMessage(msg);
            appendLogs([`DEFAULTAPPS: ${msg}`]);
            return null;
          }
          rawPayload = await res.json();
        }
        const parsed = normalizeFileAssociationStatus(rawPayload);
        const previous = fileAssocStatusRef.current;
        setFileAssocStatus(parsed);
        if (parsed.supported) writeFileAssocSelection(extensions);
        const msg = describeFileAssociationOutcome(parsed, extensions, previous);
        setFileAssocMessage(msg);
        appendLogs([`DEFAULTAPPS: ${msg}`]);
        return parsed;
      } catch (err) {
        const msg = `Could not update file associations: ${(err as Error).message}`;
        setFileAssocMessage(msg);
        appendLogs([`DEFAULTAPPS: ${msg}`]);
        return null;
      } finally {
        setFileAssocBusy(false);
      }
    },
    [appendLogs],
  );

  /**
   * `keptExts`: unticked types Windows still opens in Desk2D — open the generic Default apps page (its
   * "Set a default for a file type" search) so the user can pick another program; `pendingExts` (ticked types still
   * waiting for the user's confirmation) are named in the same guidance.
   */
  const openWindowsDefaultApps = useCallback((keptExts?: readonly string[], pendingExts?: readonly string[]) => {
    const kept = (keptExts ?? []).filter(Boolean);
    const pend = kept.length > 0 ? (pendingExts ?? []).filter(Boolean) : [];
    const keptSteps =
      (pend.length > 0 ? `type ${pend.join(', ')}, choose Desk2D and click "Set default"; then ` : '') +
      `type ${kept.join(', ')} and choose the program you want`;
    const OPENED_DEFAULT_APPS_MSG =
      kept.length > 0
        ? `Windows Settings is open on Default apps: under "Set a default for a file type" ${keptSteps}. Come back here — the status updates automatically.`
        : 'Windows Settings is open on the Default apps page: click a file type that lists Desk2D, choose Desk2D, then click "Set default". Come back here — the status updates automatically.';
    const OPEN_DEFAULT_APPS_FAILED_MSG =
      kept.length > 0
        ? `Could not open Windows Settings automatically. Open Start → Settings → Apps → Default apps; under "Set a default for a file type" ${keptSteps}.`
        : 'Could not open Windows Settings automatically. Open Start → Settings → Apps → Default apps, search for Desk2D, and choose it for each file type.';
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      void tauriInvoke('open_windows_default_apps', { generic: kept.length > 0 })
        .then((opened) => {
          if (opened) {
            setFileAssocMessage(OPENED_DEFAULT_APPS_MSG);
            appendLogs(['DEFAULTAPPS: Opened Windows Settings -> Default Apps.']);
          } else {
            setFileAssocMessage(
              OPEN_DEFAULT_APPS_FAILED_MSG,
            );
          }
        })
        .catch(() => {
          setFileAssocMessage(
            OPEN_DEFAULT_APPS_FAILED_MSG,
          );
        });
      return;
    }
    void fetch('/__open-default-apps', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'X-Free2dCad-Action': '1' },
    })
      .then((r) => {
        if (r.ok) {
          setFileAssocMessage(
            kept.length > 0
              ? `Windows Settings is open. Go back to the main Apps → Default apps page; under "Set a default for a file type" ${keptSteps}.`
              : OPENED_DEFAULT_APPS_MSG,
          );
          appendLogs(['DEFAULTAPPS: Opened Windows Settings -> Default Apps.']);
        }
      })
      .catch(() => {
        setFileAssocMessage(
          OPEN_DEFAULT_APPS_FAILED_MSG,
        );
      });
  }, [appendLogs]);

  const handleUpdateSuppressDefaultAppPrompt = useCallback(
    (suppressed: boolean) => {
      const saved = writeSuppressDefaultAppPrompt(suppressed);
      setSuppressDefaultAppPrompt(saved);
      appendLogs([
        saved
          ? 'Settings: Startup default-app prompt disabled (re-enable anytime in Settings).'
          : 'Settings: Startup default-app prompt enabled.',
      ]);
    },
    [appendLogs],
  );

  // Prompt on startup to register Free2dCad as default app for CAD files until user checks "Don't ask again"
  // or all supported CAD file types are already set to Free2dCad.
  useEffect(() => {
    if (startupAssocCheckedRef.current || !startupReady || welcome || !defaults.configured || startupFile.current) return;
    startupAssocCheckedRef.current = true;
    void fetchFileAssociations().then((status) => {
      if (!startupFile.current && shouldPromptForDefaultApps(status, readSuppressDefaultAppPrompt(), readFileAssocSelection())) {
        setFileAssocMessage(null);
        setDialog((cur) => (cur === null ? 'defaultApps' : cur));
      }
    });
  }, [startupReady, welcome, defaults.configured, fetchFileAssociations]);

  // Refresh live Windows file-association status whenever opening Settings or Default Apps dialog
  useEffect(() => {
    if (dialog === 'units' || dialog === 'defaultApps') {
      setFileAssocMessage(null);
      void fetchFileAssociations();
    }
  }, [dialog, fetchFileAssociations]);

  // Re-check when the user comes back from Windows Settings, so the badges turn green without
  // hunting for a Refresh button (verify-afterwards step of the Default App flow).
  useEffect(() => {
    if (dialog !== 'units' && dialog !== 'defaultApps') return;
    // Browser builds have no Windows file-type registration to re-check.
    if (fileAssocStatus && !fileAssocStatus.supported) return;
    const onFocus = () => {
      void fetchFileAssociations();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [dialog, fetchFileAssociations, fileAssocStatus]);

  const [downloadQuestion, setDownloadQuestion] = useState<ConfirmDialogRequest | null>(null);
  const renewActivation = useCallback((name: string) => {
    const da = uiLang === 'da';
    return new Promise<boolean>(resolve => setDownloadQuestion({
      title: trBi("File ready to save", "Filen er klar til at blive gemt", uiLang),
      message: da ? 'Vælg, hvor du vil gemme “' + name + '”.' : 'Choose where to save “' + name + '”.',
      confirmLabel: trBi("Choose location", "Vælg placering", uiLang),
      cancelLabel: trBi("Cancel", "Annuller", uiLang),
      onCancel: () => resolve(false), onConfirm: () => resolve(true),
    }));
  }, [uiLang]);

  /** Record export format and optional workflow completion ONLY when the download/native save actually succeeded. */
  const downloadBlobWithUsage = useCallback(
    async (blob: Blob, filename: string, formatHint?: string, workflowId?: UsageWorkflowId | string | null, origin?: SaveOrigin, example = tabsRef.current.find(t=>t.tabId===currentTabIdRef.current)?.example) => {
      // Only a new save supersedes a pending save. A PDF export still needs the drawing's answer.
      const res = await downloadBlobFile(blob, filename, { origin, renewActivation: origin?.choose ? renewActivation : undefined });
      progressExport(res,formatHint??filename,!!example);
      // A cancelled save dialog is not a finished export.
      if (/\.pdf$/i.test(filename) && !res.cancelled) notePdfExportOutcome(res.saved ? 'ok' : 'failed');
      if (res.saved) {
        recordUsageFileExport(formatHint ?? filename);
        if (workflowId) recordUsageWorkflowDone(workflowId);
        notifyDesktopNudgeSaveOrExport();
      }
      return res;
    },
    [notifyDesktopNudgeSaveOrExport, renewActivation],
  );

  const reconcileInstanceAutosaveForTabs = useCallback((nextTabs: ReadonlyArray<DocTabState>) => {
    const remainingDirtyDocs: CadDocument[] = [];
    for (const t of nextTabs) {
      if (!t.dirty && !t.beditSession?.dirty) continue;
      const block = t.beditSession;
      try {
        const document = block?.dirty
          ? refreshGroupedPartsLists(saveBlockEditorSession(block.savedDoc, block.blockName, t.doc.entities, block.basePoint, t.doc.layers, t.doc.blocks, block.fields))
          : block?.savedDoc ?? t.doc;
        remainingDirtyDocs.push(rememberAutosaveFileName(document, t.sourceFileName));
      } catch {
        // Keep the previous recovery copy if a pending block draft cannot be merged.
        return;
      }
    }
    if (!remainingDirtyDocs.length) {
      void clearOwnRecoveryCopyRef.current();
      return;
    }
    if (remainingDirtyDocs.length > 0) {
      const heavyRemaining = remainingDirtyDocs.some((d) => isHeavyAutosaveDoc(d));
      const buildPayload = (docsCopy: CadDocument[]) =>
        docsCopy.length === 1
          ? { docName: autosaveLabel(docsCopy), serialized: serializeAutosaveProject(docsCopy[0]) }
          : {
              docName: autosaveLabel(docsCopy),
              serialized: JSON.stringify({
                format: 'Free2dCadAutosaveMultiTab',
                schemaVersion: 1,
                docs: docsCopy.map((d) => serializeAutosaveProject(d)),
              }),
            };
      const revs = autosaveRevisionsOf(nextTabs);
      const syncRevsAfterWrite = () => {
        ownAutosaveWrittenRef.current = true;
        for (const id of Array.from(savedRevisionsRef.current.keys())) {
          if (!revs.has(id)) {
            const snap = tabSnapshotsRef.current.get(id);
            if (!snap || !snap.dirty) savedRevisionsRef.current.delete(id);
          }
        }
        recordAutosavedRevisions(savedRevisionsRef.current, revs);
      };
      if (heavyRemaining) {
        // Skipped if a newer autosave lands before it runs (its content would be older).
        trackSettling(
          scheduledAutosaveRef,
          scheduleLargeAutosaveIdbWrite(
            instanceIdRef.current,
            autosaveLabel(remainingDirtyDocs),
            prepareAutosaveBlob(remainingDirtyDocs),
            () => {
              releaseInstanceAutosave(instanceIdRef.current);
              syncRevsAfterWrite();
            },
          ),
        );
      } else {
        const shrunk = buildPayload(remainingDirtyDocs);
        const written = writeRecoveryCopy(instanceIdRef.current, shrunk.docName, shrunk.serialized);
        if (written.local) {
          syncRevsAfterWrite();
        }
        void written.durable.then((ok) => {
          if (ok) syncRevsAfterWrite();
        });
      }
    }
  }, []);

  // The download event is not a disk-write receipt. Only the user can verify a plain browser download.
  // Save and Save As ask in a notice that stays until the user answers; `verify` is settled if the user confirms.
  // The question's drawings live in a ref, never in state: React keeps the previous render's state until the next
  // render, which would keep a closed drawing in memory. A late download belongs to its source tab even
  // if the user has switched tabs while we were fingerprinting it.
  const pendingDownloads = useRef(new Map<string, PendingDownload>());
  const nextDownloadId = useRef(0);
  const [, refreshDownloads] = React.useReducer((revision: number) => revision + 1, 0);
  // A new write supersedes the earlier question, including a Save All that covered this tab.
  const supersedeDownloads = useCallback((tabIds: string[]) => {
    for (const [owner, pending] of pendingDownloads.current) {
      if (pending.saves.some(s => tabIds.includes(s.snapshot.tabId))) {
        pendingDownloads.current.delete(owner);
        refreshDownloads();
      }
    }
  }, []);
  // "Save again" after a confirmation: goes away once Undo or Redo brings those tabs back to the downloaded file.
  const outdatedDownloadRef = useRef<{ notice: string; tabIds: string[] } | null>(null);
  const checkDownload = useCallback((name: string, closing: boolean, verify?: DownloadToVerify) => {
    const message = downloadText('Check that “{name}” finished downloading and is in your folder before closing.', name, uiLang);
    if (!closing) {
      // Every browser download says where the file went (bank-f-044-01 User Test r1).
      const where = (verify?.numbered
        ? formatUi(tUi('save.browserDownloadsNumbered', uiLang), { file: name, numbered: verify.numbered })
        : browserDownloadNote(name, uiLang, typeof (window as { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function')) + ' ';
      const notice = verify?.notice ?? (verify
        ? where + downloadText('Has “{name}” finished downloading? Click Download verified to remove the * from the tab.', name, uiLang)
        : message + (trBi(" Recovery is retained.", " Gendannelseskopien bevares.", uiLang)));
      if (verify) {
        const owner = verify.tabId ?? activeTabIdRef.current;
        if (!tabsRef.current.some(t => t.tabId === owner)) return Promise.resolve(false);
        pendingDownloads.current.set(owner, {
          id: ++nextDownloadId.current, notice: verify.detail ? notice + ' ' + verify.detail : notice, wholeTab: verify.wholeTab,
          renameBase: verify.renameBase,
          saves: verify.saves.map(lightDrawingSave), docs: new Map(verify.docs), writeSeq: fileWriteSeq(), progress: verify.progress,
        });
        if (owner === activeTabIdRef.current) setFileNotice(null);
        refreshDownloads();
      } else setFileNotice(notice);
      return Promise.resolve(false);
    }
    return new Promise<boolean>(resolve => setDownloadQuestion({
      title: trBi("Did the download finish?", "Er filen hentet?", uiLang),
      message, confirmTone: 'primary',
      confirmLabel: trBi("Download verified – close", "Filen er hentet – luk", uiLang),
      cancelLabel: trUi('Not yet', uiLang, 'download'),
      onCancel: () => resolve(false), onConfirm: () => resolve(true),
    }));
  }, [uiLang]);

  const settleDrawingSaves = useCallback((receipts: DrawingSave[]) => {
    const byId = new Map(receipts.map(r => [r.snapshot.tabId, r]));
    let settled = 0;
    const updated = tabsRef.current.map(t => {
      const r = byId.get(t.tabId);
      if (!r) return t;
      const next = applyDrawingSave(t, r);
      if (next !== t) settled++;
      return next;
    });
    if (settled) {
      const resolved = resolveSavedTabNames(updated, byId, uiLang);
      flushSync(() => setTabs(resolved));
      reconcileInstanceAutosaveForTabs(resolved);
    }
    return settled === receipts.length && settled > 0;
  }, [reconcileInstanceAutosaveForTabs, uiLang]);

  const publishSaveAsFeedback = useCallback((tabId: string, fb: ReturnType<typeof buildSaveAsFeedback>) => {
    appendLogs(fb.logLines);
    publishOutcomeRef.current?.({
      cmd: 'SAVEAS', summary: fb.summary, tone: fb.tone,
      details: fb.details.length ? fb.details : undefined, tabId,
    });
  }, [appendLogs]);

  // The user confirmed a plain download. Tabs unchanged since are saved; a tab edited since keeps its mark, but the
  // download becomes its saved copy, so Undo or Redo back to the downloaded drawing clears the mark.
  const confirmDownload = useCallback((pending: PendingDownload) => {
    const byId = new Map(pending.saves.map(r => [r.snapshot.tabId, r]));
    let settled = false;
    const changed: string[] = [];
    const updated = tabsRef.current.map(t => {
      const r = byId.get(t.tabId);
      if (!r || !r.lossless) return t;
      if (pending.renameBase !== undefined) {
        const next = applySaveAs(t, r, pending.renameBase, {});
        if (next !== t) settled = true;
        else if (t.dirty) changed.push(t.tabId);
        return next;
      }
      if (t.editRevision === r.snapshot.editRevision) {
        const next = applyDrawingSave(t, r);
        if (next !== t) {
          settled = true;
          if (pending.wholeTab) downloadedRef.current.set(t.tabId, { name: r.fileName, rev: t.editRevision });
        }
        return next;
      }
      const doc = pending.docs.get(t.tabId);
      const confirmedCopy = doc && t.sourceFileName === r.snapshot.sourceFileName ? withConfirmedCopy(t, doc, r.fileName, pending.writeSeq) : t;
      const next = confirmedCopy !== t ? { ...confirmedCopy, newDrawing: undefined, fromTemplate: undefined } : confirmedCopy;
      if (next.dirty) changed.push(t.tabId);
      return next;
    });
    const resolved = resolveSavedTabNames(updated, byId, uiLang);
    flushSync(() => setTabs(resolved));
    reconcileInstanceAutosaveForTabs(resolved);
    if (settled && pending.saveAsFeedback) publishSaveAsFeedback(pending.saves[0].snapshot.tabId, pending.saveAsFeedback);
    if (settled && pending.progress) progress(pending.progress);
    if (changed.length) {
      const notice = trBi("The drawing changed after this download. Save again.", "Tegningen er ændret efter denne download. Gem igen.", uiLang);
      outdatedDownloadRef.current = { notice, tabIds: changed };
      setFileNotice(notice);
    }
  }, [reconcileInstanceAutosaveForTabs, uiLang, publishSaveAsFeedback]);

  // Serializing an old revision may take longer than serializing a newer one. Do not let an old
  // save overtake a new one, or let a second close request replace a pending download question.
  const saving = useRef(false);
  const [checkingSave, setCheckingSave] = useState(false);
  const runSave = useCallback(async <T,>(work: () => Promise<T>): Promise<T | false> => {
    if (saving.current) {
      setFileNotice(trBi("A save is in progress. Try again shortly.", "En gemning er i gang. Prøv igen om lidt.", uiLang));
      return false;
    }
    saving.current = true;
    try {
      return await work();
    } catch (error) {
      setFileNotice(trBi("Save failed. Try Save As and check the folder.", "Gemning mislykkedes. Prøv Gem som, og kontrollér mappen.", uiLang));
      appendLogs([String(error)]);
      return false;
    } finally {
      saving.current = false;
      setCheckingSave(false);
    }
  }, [uiLang, appendLogs]);

  const copyRequiredTab = useRef<string | null>(null);
  /** A DWG save notice whose objects were written as loose geometry offers a copy that keeps them editable (gem-dwg-maal-besked). */
  const editableCopy = useRef<{ notice: string; tabId: string; formats: ('f2d' | 'dxf')[] } | null>(null);
  const confirmArrayCopy = useCallback((message: string) => new Promise<boolean>(resolve => {
    setDownloadQuestion({
      title: trBi("Create a static DXF copy?", "Opret en statisk DXF-kopi?", uiLang),
      message,
      confirmTone: 'primary', defaultFocus: 'cancel',
      confirmLabel: trBi("Create DXF copy", "Opret DXF-kopi", uiLang),
      cancelLabel: trBi("Cancel", "Annuller", uiLang),
      onConfirm: () => resolve(true), onCancel: () => resolve(false),
    });
  }), [uiLang]);
  const confirmLinkedDxf = useCallback((tabId: string, message: string) => new Promise<boolean>(resolve => {
    setDownloadQuestion({
      title: trBi("DXF not saved", "DXF blev ikke gemt", uiLang),
      message,
      confirmLabel: tUi('imageLink.package', uiLang),
      secondaryLabel: tUi('imageLink.saveAnyway', uiLang),
      cancelLabel: trBi("Cancel", "Annuller", uiLang),
      onConfirm: () => {
        // Save & Close may have been requested on an inactive tab. Package that drawing, leaving it open.
        const index = tabsRef.current.findIndex(tab => tab.tabId === tabId);
        if (index >= 0) {
          setActiveTabIdx(index);
          openModal('package', 'etransmit');
        }
        resolve(false);
      },
      onSecondary: () => resolve(true),
      onCancel: () => resolve(false),
    });
  }), [openModal, uiLang]);

  // bank-f-054: after NEST the packed copies lie next to their originals, so a cutting file of the whole drawing makes
  // a laser cut every part twice. Exports ask per tab and NEST run. Only "Sheets only" is kept for that run: "Whole
  // drawing" is used for that one export, so the next file asks again (nest-eksport-rest User Test R1 B4).
  const nestExportAnswers = useRef(new Map<string, { key: string; choice: Exclude<NestExportChoice, 'cancel'> }>());
  const nestSavedNotices = useRef(new Map<string, string>());
  const nestSheetsNotice = useRef<{ notice: string; tabId: string; replaced?: boolean } | null>(null);
  // "Nothing on this sheet prints" replaces an empty PDF. Its Open Layers button stays until OK, Esc or another notice.
  const nothingToPrintNotice = useRef<string | null>(null);
  /** »Not in the file: …« after a sheets-only cutting file: stays until closed, so the user can read which layers are missing. */
  const nestLeftOutNotice = useRef<string | null>(null);
  const chooseNestExport = useCallback(async (tabId: string, info: NestExportInfo, drawingName?: string): Promise<NestExportChoice> => {
    const remembered = nestExportAnswers.current.get(tabId);
    if (remembered && remembered.key === info.key) return remembered.choice;
    const text = nestExportQuestionText(info, uiLang);
    const choice = await new Promise<NestExportChoice>(resolve => setDownloadQuestion({
      title: text.title,
      // Batch export asks per drawing: name it, so the user knows which one the question is about.
      message: drawingName ? `“${drawingName}”: ${text.message}` : text.message,
      // What Whole drawing also holds that is not for cutting (dimensions, helper lines), counted by the shared layer rule.
      detail: text.wholeNote ? `${text.detail} ${text.wholeNote}` : text.detail,
      confirmTone: 'primary',
      defaultFocus: 'confirm',
      confirmLabel: text.sheets,
      secondaryLabel: text.whole,
      cancelLabel: text.cancel,
      onConfirm: () => resolve('sheets'),
      onSecondary: () => resolve('whole'),
      onCancel: () => resolve('cancel'),
    }));
    if (choice === 'sheets') nestExportAnswers.current.set(tabId, { key: info.key, choice });
    return choice;
  }, [uiLang]);
  /**
   * kerf-foraeldet-skaerefil-01: a sheet file after NEST never carries an out-of-date kerf toolpath (the same rule as
   * the G-code). The file is not written; the notice says what is old and offers the one click that makes it again.
   */
  const staleKerfNotice = useRef<{ notice: string; tabId: string } | null>(null);
  const blockStaleSheetKerf = useCallback((tabId: string, target: CadDocument, drawingName?: string): boolean => {
    const stale = nestSheetsStaleKerf(target);
    if (stale.length === 0) return false;
    const text = staleKerfFileText(stale.length, uiLang);
    const notice = drawingName ? `“${drawingName}”: ${text}` : text;
    staleKerfNotice.current = { notice, tabId };
    setFileNotice(notice);
    appendLogs([notice]);
    return true;
  }, [appendLogs, uiLang]);
  const checkedSheetFile = useCallback((sheets: CadDocument, cutOnly = false) => {
    const file = sheetCutFile(sheets, cutOnly);
    if (file.doc) return file.doc;
    const message = file.error === 'stale' ? staleKerfFileText(file.count, uiLang)
      : file.error === 'missing' ? camMissingKerfText(file.count, uiLang)
      : trUi('Use the kerf of the box or make the box again for this cutter.', uiLang);
    const notice = '“' + sheets.name + '” · ' + message;
    setFileNotice(notice);
    appendLogs([notice]);
    return null;
  }, [uiLang, appendLogs]);
  /** The command line, scripts and host actions never stop on the question: they write the whole drawing and warn. */
  const warnNestExport = useCallback((cmd: string, target: CadDocument) => {
    if (inspectNestExport(target).doubled) appendLogs([`${cmd}: ${nestExportWarning(uiLang)}`]);
  }, [appendLogs, uiLang]);
  /** Save / Save As in DXF or DWG keeps the whole drawing (it is the drawing file) and points to the sheets-only export once per NEST run. */
  const noteNestSavedWhole = useCallback((tabId: string, saved: CadDocument, showNotice = true): boolean => {
    const info = inspectNestExport(saved);
    if (!info.doubled) return false;
    appendLogs([nestExportWarning(uiLang)]);
    if (!showNotice || nestSavedNotices.current.get(tabId) === info.key) return false;
    nestSavedNotices.current.set(tabId, info.key);
    const notice = nestSavedWholeNotice(uiLang);
    nestSheetsNotice.current = { notice, tabId };
    setFileNotice(notice);
    return true;
  }, [appendLogs, uiLang]);

  const copyRequiredNotice = trBi("Original unchanged. This edit cannot be safely saved in the original DXF. Save a copy with a new name.", "Originalen er urørt. Denne rettelse kan ikke gemmes sikkert i den oprindelige DXF. Gem en kopi med et nyt navn.", uiLang);
  /** Tabs whose user already answered the DWG loss question: it is asked once per drawing. */
  const askedDwgLoss = useRef(new Set<string>());
  /**
   * Sketch dimensions that only show on screen (skitsemaal-eksport-01), per tab: how many there were when the DXF or
   * DWG question was answered. More of them asks again, so new ones are never left out without a word.
   */
  const askedDwgSketch = useRef(new Map<string, number>());
  const askedDxfSketch = useRef(new Map<string, number>());
  /**
   * What the DXF/DWG question says about sketch dimensions that only show on screen, and whether it offers "Show
   * sketch dimensions as dimensions" (only for the drawing in front, outside the Block Editor: it changes that tab).
   */
  const sketchDimSaveOffer = useCallback((tabId: string, doc?: CadDocument) => {
    const plan = doc ? planSketchDimConversion(doc) : { convertible: 0, skipped: [] };
    const lost = plan.convertible + plan.skipped.length;
    const tab = tabsRef.current.find(t => t.tabId === tabId);
    const note = !lost ? '' : [
      lost === 1
        ? trUi('1 sketch dimension only shows on screen and is left out of PDF, DXF and DWG.', uiLang)
        : trFmt('{count} sketch dimensions only show on screen and are left out of PDF, DXF and DWG.', { count: lost }, uiLang),
      sketchDimSkipNote(plan.skipped, uiLang),
    ].filter(Boolean).join(' ');
    return {
      lost,
      note,
      canConvert: plan.convertible > 0 && tabId === currentTab.tabId && !tab?.beditSession,
      askAgain: (asked: Map<string, number>) => lost > (asked.get(tabId) ?? 0),
      answered: (asked: Map<string, number>, converted: boolean) => asked.set(tabId, converted ? plan.skipped.length : lost),
    };
  }, [uiLang, currentTab.tabId]);
  /**
   * "Show sketch dimensions as dimensions" chosen in the DXF/DWG question: the drawing gets them (one Undo step) and
   * the file is written from that drawing, so it holds them as dimensions.
   */
  const showSketchDimsForSave = useCallback((doc: CadDocument): CadDocument => {
    const res = convertSketchDimsToDimensions(doc);
    if (!res.dimensionIds.length) return doc;
    commitDocChange((d) => (d === doc ? res.doc : convertSketchDimsToDimensions(d).doc), true, {
      skipConstraintSolve: true, undoLabel: 'Show sketch dimensions as dimensions',
    });
    appendLogs([sketchDimConversionMessage(res, uiLang)]);
    return res.doc;
  }, [commitDocChange, appendLogs, uiLang]);
  /** Tabs already told that other programs show the nearest DWG colors: said once per drawing. */
  const paletteTold = useRef(new Set<string>());
  /** Tabs opened from another program's DWG that were told what the new DWG lacks: said once per drawing. */
  const foreignDwgTold = useRef(new Set<string>());
  /** What a DWG save of a drawing opened from another program's DWG lacks, until said once (director, 24/12). */
  const foreignDwgLine = useCallback((tab: { tabId: string; saveOrigin?: SaveOrigin }) =>
    tab.saveOrigin?.foreignDwg && !foreignDwgTold.current.has(tab.tabId) ? foreignDwgNote(tab.saveOrigin.foreignDwg, uiLang) : '',
  [uiLang]);
  const saveProjectRef = useRef<((overrideDoc?: CadDocument, keepDirty?: boolean, forceFormat?: DefaultDrawingFormat,
    target?: DocTabState, closing?: boolean, interactive?: boolean) => Promise<boolean>) | null>(null);
  const usedPdfNamesRef = useRef(new Map<string, Map<string, string>>());
  /**
   * The first interactive save of a drawing as DWG that would lose editable content asks first: save as DWG, also
   * save a .f2d (recommended), or cancel. Never when only DWG's palette changes colors, and never for the command
   * line, scripts or host actions (they log the warning instead).
   */
  const askDwgLoss = useCallback((tabId: string, notices: readonly string[], foreign = '', doc?: CadDocument) => {
    const sketch = sketchDimSaveOffer(tabId, doc);
    if (askedDwgLoss.current.has(tabId) && !sketch.askAgain(askedDwgSketch.current)) return Promise.resolve('dwg' as const);
    const q = dwgLossQuestionWithLinks(notices, uiLang);
    if (!q) return Promise.resolve('dwg' as const);
    // What the new DWG lacks from another program's original goes in the same question, never a second dialog.
    return new Promise<'dwg' | 'both' | 'cancel' | 'convert'>(resolve => setDownloadQuestion({
      title: q.title, message: [q.message, sketch.note, foreign].filter(Boolean).join(' '), detail: q.detail,
      confirmLabel: q.alsoF2d, confirmTone: 'primary', defaultFocus: 'confirm',
      secondaryLabel: sketch.lost ? trUi('Save DWG without them', uiLang) : q.saveDwg, cancelLabel: q.cancel,
      ...(sketch.canConvert ? { extraLabel: trUi('Show sketch dimensions as dimensions', uiLang), onExtra: () => resolve('convert') } : {}),
      onConfirm: () => resolve('both'), onSecondary: () => resolve('dwg'), onCancel: () => resolve('cancel'),
    })).then(choice => {
      if (choice !== 'cancel') askedDwgLoss.current.add(tabId);
      if (choice !== 'cancel') sketch.answered(askedDwgSketch.current, choice === 'convert');
      if (choice !== 'cancel' && foreign) foreignDwgTold.current.add(tabId);
      return choice;
    });
  }, [uiLang, sketchDimSaveOffer]);
  /**
   * Batch export to DWG asks the same question for all its drawings at once, before the archive is saved: what each
   * file loses, and whether the .f2d files go in the ZIP too (dwg-xref-tab-01). Asked every time: it is a new archive.
   */
  const askDwgLossFiles = useCallback((files: readonly { fileName: string; notices: readonly string[] }[]) => {
    const q = dwgLossQuestionFiles(files, uiLang);
    if (!q) return Promise.resolve('dwg' as const);
    return new Promise<'dwg' | 'both' | 'cancel'>(resolve => setDownloadQuestion({
      title: q.title, message: q.message, detail: q.detail,
      confirmLabel: q.alsoF2d, confirmTone: 'primary', defaultFocus: 'confirm',
      secondaryLabel: q.saveDwg, cancelLabel: q.cancel,
      onConfirm: () => resolve('both'), onSecondary: () => resolve('dwg'), onCancel: () => resolve('cancel'),
    }));
  }, [uiLang]);
  /**
   * dxf-xref-tab-01: the same question before a DXF save of a drawing whose DXF keeps XREFs only as blocks or leaves
   * out constraints and variables: save as DXF, also save a .f2d (recommended), or cancel. Asked once per drawing,
   * never for the command line, scripts or a drawing without loss. With arrays the DXF cannot keep, the array question names these losses too (withDxfLossText).
   */
  const askedDxfLoss = useRef(new Set<string>());
  /** nybegynder-emne-01: what a DXF holds besides the part, in plain words. */
  const laserExtrasText = useCallback((x: LaserFileExtras, lang: AppLanguage) => x.dimensions > 0 && x.sheets > 0
    ? trFmt('This DXF file also holds the dimensions ({v0}) and the sheets with their viewports ({v1}).', { v0: x.dimensions, v1: x.sheets }, lang)
    : x.sheets > 0
      ? trFmt('This DXF file also holds the sheets with their viewports ({v0}).', { v0: x.sheets }, lang)
      : trFmt('This DXF file also holds the dimensions ({v0}).', { v0: x.dimensions }, lang), []);
  // Ask about scope and extras together. An invalid selection never silently becomes a whole-drawing download.
  const askLaserFile = useCallback((doc: CadDocument, x: LaserFileExtras | null, ids: ReadonlySet<string>,
    layers: ReturnType<typeof laserLayerOptions>, omitIso: boolean) =>
    new Promise<{ doc: CadDocument; keep: boolean; count?: LaserCount } | null>(resolve => {
      const hasBends = doc.entities.some(e => e.layer.toUpperCase() === 'BEND');
      const omitted = new Set(layers.filter(l => !l.included).map(l => l.key));
      const extras = !x ? '' : x.dimensions > 0 && x.sheets > 0
        ? trFmt('Also in the file: dimensions ({v0}) and sheets with content ({v1}).', { v0: x.dimensions, v1: x.sheets }, uiLang)
        : x.sheets > 0
          ? trFmt('Also in the file: sheets with content ({v0}).', { v0: x.sheets }, uiLang)
          : trFmt('Also in the file: dimensions ({v0}).', { v0: x.dimensions }, uiLang);
      const warning = [
        x ? trUi('A laser may cut them as lines. Your drawing stays as it is.', uiLang) : '',
        omitIso ? isoCutNotice(uiLang) : '',
        hasBends ? trUi('The laser file always omits lines and labels on BEND.', uiLang) : '',
      ].filter(Boolean).join(' ');
      let keep = false;
      type PathChoice = 'include' | 'omit' | 'whole';
      let paths: PathChoice | undefined;
      const show = () => {
        const copy = laserFileDocument(doc, true, omitted);
        const empty = !hasLaserGeometry(copy);
        const openPaths = hasPotentialOpenPaths(copy);
        const counts = ids.size || openPaths ? laserSelection(copy, ids) : null;
        const scope = ids.size ? counts : null;
        const selected = scope?.selected;
        const withOpen = scope?.withOpen;
        const layerOptions = layers.length ? (
          <fieldset className="laser-file-layers">
            <legend>{trUi('Layers', uiLang)}</legend>
            {layers.map(l => (
              <label key={l.key} className="check-row">
                <input type="checkbox" checked={!omitted.has(l.key)} onChange={event => {
                  if (event.target.checked) omitted.delete(l.key);
                  else omitted.add(l.key);
                  paths = undefined;
                  show();
                }} />
                <span>{l.name}</span>
                {!l.included && <small>{[
                  !l.visible || l.frozen ? trUi('Hidden or frozen layer', uiLang, 'nestSkip') : '',
                  l.printable === false ? trUi('Plot off', uiLang) : '',
                ].filter(Boolean).join(' · ')}</small>}
              </label>
            ))}
          </fieldset>
        ) : null;
        const all = trUi('Whole drawing', uiLang) + (scope ? ` (${scope.whole.parts})` : '');
        const choice = selected?.parts === 1 ? trUi('Only the selected part', uiLang) : trUi('Only the selection', uiLang);
        const askExtras = !scope && x;
        const invalidSelection = scope && !selected && !withOpen
          ? trUi('No cutting outline selected. Select a part instead of dimensions or guides, or save the whole drawing.', uiLang) : '';
        const pathWarning = !openPaths ? '' : scope
          ? trUi('The whole drawing may include open paths that are not in the part count.', uiLang)
          : trUi('Nothing is selected. The whole drawing may include open paths. Cancel to select parts first.', uiLang);
        const totals = (c: LaserCount, open: number) => trFmt('Parts {v0} · Holes {v1} · Open paths {v2}',
          { v0: c.parts, v1: c.holes, v2: open }, uiLang);
        const radio = (value: PathChoice, label: string, c: LaserCount, open: number) => (
          <label className="check-row">
            <input type="radio" name="laser-paths" value={value} checked={paths === value}
              onChange={() => { paths = value; show(); }} />
            <span>{label}<br />{totals(c, open)}</span>
          </label>
        );
        const options = withOpen && scope ? <>
          <fieldset className="laser-file-layers">
            <legend>{trUi('What should the laser file contain?', uiLang)}</legend>
            {radio('include', trUi('Selection including selected open paths', uiLang), withOpen, withOpen.open)}
            {selected && radio('omit', trUi('Selection without selected open paths', uiLang), selected, selected.open)}
            {radio('whole', trUi('Whole drawing', uiLang), scope.whole, scope.wholeOpen)}
          </fieldset>
          {layerOptions}
        </> : layerOptions;
        const output = paths === 'whole' ? null : paths === 'include' ? withOpen : selected;
        setDownloadQuestion({
          title: trUi('Laser file (DXF)', uiLang),
          message: empty ? trUi('Choose a layer with geometry to save.', uiLang)
            : withOpen ? selected ? trUi('Choose whether to include the selected open paths.', uiLang)
              : trUi('The selection contains open paths but no closed outlines. Cancel to select again.', uiLang)
            : invalidSelection || pathWarning || trUi('What should the laser file contain?', uiLang),
          detail: [
            invalidSelection && pathWarning,
            !withOpen && openPaths && counts && [
              selected && `${choice} — ${totals(selected, selected.open)}`,
              `${trUi('Whole drawing', uiLang)} — ${totals(counts.whole, counts.wholeOpen)}`,
            ].filter(Boolean).join('. '),
            selected?.addedHoles ? camAddedHolesText(selected.addedHoles, uiLang).trim() : '',
            extras, warning, trUi('Check all paths before cutting. The DXF does not set machine operations.', uiLang),
          ].filter(Boolean).join(' '),
          options,
          checkbox: scope && x ? { label: trUi('Keep them', uiLang), onChange: value => { keep = value; } } : undefined,
          confirmLabel: withOpen ? trUi('Save DXF', uiLang) : askExtras ? trUi('Leave them out', uiLang) : scope ? `${choice} (${selected?.parts ?? 0})` : all,
          confirmTone: 'primary', defaultFocus: empty || withOpen || (scope ? !selected : openPaths) ? 'cancel' : 'confirm',
          confirmDisabled: empty || (withOpen ? !paths : !!scope && !selected),
          secondaryLabel: askExtras ? trUi('Keep them', uiLang) : scope && !withOpen ? all : undefined,
          secondaryDisabled: empty,
          cancelLabel: trUi('Cancel', uiLang),
          onCancel: () => resolve(null),
          onConfirm: () => resolve({ doc: output?.doc ?? copy, keep, count: output ?? scope?.whole }),
          onSecondary: () => resolve({ doc: copy, keep: !!askExtras || keep, count: scope?.whole }),
        });
      };
      show();
    }), [uiLang]);
  const publishOutcomeRef = useRef<((raw: Omit<CommandOutcomeBanner, 'id'>, sourceDoc?: CadDocument) => void) | null>(null);
  const saveLaserCopyRef = useRef<(ask: boolean) => void>(() => {});
  const askDxfLoss = useCallback((tabId: string, doc: CadDocument, offerSketch = true) => {
    const sketch = sketchDimSaveOffer(tabId, offerSketch ? doc : undefined);
    if (askedDxfLoss.current.has(tabId) && !sketch.askAgain(askedDxfSketch.current)) return Promise.resolve('dxf' as const);
    const q = dxfLossQuestion(dxfLosses(doc), uiLang);
    if (!q) return Promise.resolve('dxf' as const);
    return new Promise<'dxf' | 'both' | 'cancel' | 'convert'>(resolve => setDownloadQuestion({
      title: q.title, message: [q.message, sketch.note].filter(Boolean).join(' '), detail: q.detail,
      confirmLabel: q.alsoF2d, confirmTone: 'primary', defaultFocus: 'confirm',
      secondaryLabel: sketch.lost ? trUi('Save DXF without them', uiLang) : q.saveDxf, cancelLabel: q.cancel,
      ...(sketch.canConvert ? { extraLabel: trUi('Show sketch dimensions as dimensions', uiLang), onExtra: () => resolve('convert') } : {}),
      onConfirm: () => resolve('both'), onSecondary: () => resolve('dxf'), onCancel: () => resolve('cancel'),
    })).then(choice => {
      if (choice !== 'cancel') askedDxfLoss.current.add(tabId);
      if (choice !== 'cancel') sketch.answered(askedDxfSketch.current, choice === 'convert');
      return choice;
    });
  }, [uiLang, sketchDimSaveOffer]);
  /** Batch export to DXF: one question for all its drawings, before the archive is saved (dxf-xref-tab-01). */
  const askDxfLossFiles = useCallback((files: readonly { fileName: string; losses: DxfLosses }[]) => {
    const q = dxfLossQuestionFiles(files, uiLang);
    if (!q) return Promise.resolve('dxf' as const);
    return new Promise<'dxf' | 'both' | 'cancel'>(resolve => setDownloadQuestion({
      title: q.title, message: q.message, detail: q.detail,
      confirmLabel: q.alsoF2d, confirmTone: 'primary', defaultFocus: 'confirm',
      secondaryLabel: q.saveDxf, cancelLabel: q.cancel,
      onConfirm: () => resolve('both'), onSecondary: () => resolve('dxf'), onCancel: () => resolve('cancel'),
    }));
  }, [uiLang]);
  /** After the DWG save the user asked for: the .f2d copy, once the DWG save has finished. */
  const saveF2dAfter = useCallback((tabId: string) => {
    setTimeout(() => {
      const tab = tabsRef.current.find(t => t.tabId === tabId);
      if (tab) void saveProjectRef.current?.(undefined, false, 'f2d', tab);
    }, 0);
  }, []);
  const handleSaveProject = useCallback(
    async (overrideDoc?: CadDocument, keepDirty = false, forceFormat?: DefaultDrawingFormat,
      target = currentTab, closing = false, interactive = false): Promise<boolean> => {
      // A drawing started from a template (.dwt, .f2dt, or built-in template) is a new untitled drawing:
      // first Save always asks for a drawing name via Save As… so the template can never be overwritten.
      // Checked before `runSave` so Save As can run its own save and return whether the tab settled (e.g. Save & Close).
      if (target.fromTemplate && !forceFormat && !overrideDoc) {
        if (saving.current) {
          setFileNotice(trBi("A save is in progress. Try again shortly.", "En gemning er i gang. Prøv igen om lidt.", uiLang));
          return false;
        }
        if (closing && (target.beditSession?.dirty || !tabsRef.current.some(t => t.tabId === target.tabId && t.editRevision === target.editRevision))) {
          setFileNotice(trBi("The tab changed. Review it before closing.", "Fanen er ændret. Kontrollér tegningen inden lukning.", uiLang));
          return false;
        }
        return requestSaveAs(target.tabId, { closing });
      }
      return runSave(async () => {
      const snapshotBedit = target.beditSession;
      if (closing && target.beditSession?.dirty) {
        const msg = trFmt(
          "Block Editor ({v0}) has unsaved edits. Save or close the block (BSAVE / BCLOSE) before saving and closing.",
          { v0: target.beditSession.blockName },
          uiLang,
        );
        setFileNotice(msg);
        appendLogs([msg]);
        return false;
      }
      if (closing && !tabsRef.current.some(t => t.tabId === target.tabId && t.editRevision === target.editRevision)) {
        setFileNotice(trBi("The tab changed. Review it before closing.", "Fanen er ændret. Kontrollér tegningen inden lukning.", uiLang));
        return false;
      }
      let targetDoc = snapshotBedit
        ? snapshotBedit.savedDoc
        : isCadDoc(overrideDoc)
          ? overrideDoc
          : target.doc;
      const saveFormat = forceFormat ?? resolveDrawingFileFormat(target.sourceFileName, defaultDrawingFormat);
      const savedName = target.sourceFileName?.toLowerCase().endsWith('.' + saveFormat)
        ? target.sourceFileName : formatDrawingFileName(targetDoc.name, saveFormat);
      // seneste-filer-web: a browser without a Save dialog only downloads. The same drawing, unchanged since its last
      // download under this name, is not downloaded again (the browser would add a numbered copy).
      const plainDownload = !getTauriInvoke() && typeof (window as { showSaveFilePicker?: unknown }).showSaveFilePicker !== 'function';
      const wholeTab = !forceFormat && !overrideDoc && !keepDirty && !snapshotBedit?.dirty;
      const lastDownload = downloadedRef.current.get(target.tabId);
      if (plainDownload && wholeTab && !closing && lastDownload?.name === savedName && lastDownload.rev === target.editRevision) {
        const message = trFmt('No changes since “{name}” was downloaded, so it was not downloaded again. Use Save As for another copy.', { name: savedName }, uiLang);
        setFileNotice(message);
        appendLogs([message]);
        return false;
      }
      const numbered = plainDownload && (downloadedNamesRef.current.has(savedName) ||
        recentEntriesRef.current.some((e) => e.how === 'downloaded' && e.name === savedName))
        ? savedName.replace(/(\.[^.]+)$/, ' (1)$1') : undefined;
      if (target.saveOrigin?.destination?.key && !forceFormat && !overrideDoc) {
        setCheckingSave(true);
        setFileNotice(uiLang === 'da' ? 'Kontrollerer og gemmer ' + savedName + '…' : 'Checking and saving ' + savedName + '…');
      }
      let saveLogs: string[];
      let notes: string[] = [];
      let info: string[] = [];
      let blobToSave: Blob;
      // A DXF written by Desk2D (not the opened file kept as it was): its losses are asked first (dxf-xref-tab-01).
      let dxfWritten = false;
      let linkedCopy = false;
      try {
        await freeMemoryBeforeLargeSave();
        if (saveFormat === 'dwg') {
          const { bytes: dwgBytes, notices: simplifications, info: paletteInfo } = serializeDrawingDwg(targetDoc);
          notes = simplifications;
          info = paletteInfo;
          blobToSave = new Blob([dwgBytes as unknown as BlobPart], { type: 'application/octet-stream' });
          saveLogs = [trBi('Saved DWG', 'Gemt DWG', uiLang) + ' "' + savedName + '" (AC1015, ' + dwgBytes.length + ' bytes).'];
        } else if (saveFormat === 'dxf') {
          const opened = !forceFormat && !overrideDoc && !keepDirty && !snapshotBedit?.dirty ? target.saveOrigin : undefined;
          const preserved = opened && hasComplexDxf(opened) ? await preserveComplexDxf(opened, targetDoc) : undefined;
          const { notes: simplifications, info: dxfInfo, arrayNotice, hasLinkedImages } = preserved
            ? { notes: [], info: [], arrayNotice: undefined, hasLinkedImages: false } : inspectDxfExport(targetDoc, uiLang, target.saveOrigin?.dxfVersion);
          // A normal Save must never replace a bound file or settle an editable array as static geometry.
          if (arrayNotice && hasLinkedImages) {
            setFileNotice(null);
            const message = withDxfLossText(arrayNotice, dxfLossQuestion(dxfLosses(targetDoc), uiLang));
            if (!await confirmLinkedDxf(target.tabId, message)) return false;
            linkedCopy = true;
          } else if (arrayNotice) {
            setFileNotice(null);
            setDownloadQuestion({
              title: trBi("DXF not saved", "DXF blev ikke gemt", uiLang),
              message: arrayNotice,
              detail: savedName,
              confirmLabel: trBi("Save As…", "Gem som…", uiLang),
              cancelLabel: trBi("Cancel", "Annuller", uiLang),
              onConfirm: () => openSaveAsFor(target.tabId),
            });
            return false;
          }
          if (!linkedCopy && opened && !preserved && (hasComplexDxf(opened) || (opened.destination?.key && simplifications.length) ||
              (opened.id && opened.protectExisting))) {
            copyRequiredTab.current = target.tabId;
            setFileNotice(copyRequiredNotice);
            appendLogs([copyRequiredNotice, ...simplifications]);
            return false;
          }
          notes = simplifications;
          info = dxfInfo;
          dxfWritten = !preserved;
          blobToSave = preserved ?? await writeDxfBlobAsync(targetDoc, { version: target.saveOrigin?.dxfVersion, isMemoryExhausted: () => isJsHeapNearLimit(), xrefsAsBlocks: true });
          saveLogs = [trBi('Saved DXF', 'Gemt DXF', uiLang) + ' "' + savedName + '".'];
        } else {
          blobToSave = await serializeProjectBlob(targetDoc, { isMemoryExhausted: () => isJsHeapNearLimit() });
          saveLogs = [trBi('Saved project', 'Gemt projekt', uiLang) + ' "' + savedName + '".'];
        }
      } catch (err) {
        progressExport({saved:false,cancelled:false,via:'',tooLargeBytes:isSaveTooLargeError(err)?1:undefined},saveFormat,!!target.example);
        // The file text outgrew the engine's string limit or the memory the app can use.
        if (isSaveTooLargeError(err)) {
          const msg = saveTooLargeMessage(savedName, uiLang);
          setFileNotice(msg);
          appendLogs([saveTooLargeLogLine(msg, err)]);
        } else {
          setFileNotice(saveFailedMessage(savedName, {error: String(err)}, uiLang));
          appendLogs([`Save error (${savedName}): ${(err as Error).message}`]);
        }
        return false;
      }

      let alsoF2d = false;
      if (interactive && saveFormat === 'dwg') {
        const choice = await askDwgLoss(target.tabId, notes, foreignDwgLine(target), snapshotBedit || overrideDoc ? undefined : targetDoc);
        if (choice === 'cancel') {
          setFileNotice(null);
          appendLogs([`Save cancelled ("${savedName}").`]);
          return false;
        }
        if (choice === 'convert') {
          targetDoc = showSketchDimsForSave(targetDoc);
          const again = serializeDrawingDwg(targetDoc);
          notes = again.notices;
          info = again.info;
          blobToSave = new Blob([again.bytes as unknown as BlobPart], { type: 'application/octet-stream' });
          saveLogs = [trBi('Saved DWG', 'Gemt DWG', uiLang) + ' "' + savedName + '" (AC1015, ' + again.bytes.length + ' bytes).'];
        }
        alsoF2d = choice === 'both';
      }
      if (interactive && dxfWritten && !linkedCopy) {
        const choice = await askDxfLoss(target.tabId, targetDoc, !snapshotBedit && !overrideDoc);
        if (choice === 'cancel') {
          setFileNotice(null);
          appendLogs([`Save cancelled ("${savedName}").`]);
          return false;
        }
        if (choice === 'convert') {
          targetDoc = showSketchDimsForSave(targetDoc);
          const again = inspectDxfExport(targetDoc, uiLang, target.saveOrigin?.dxfVersion);
          notes = again.notes;
          info = again.info;
          blobToSave = await writeDxfBlobAsync(targetDoc, { version: target.saveOrigin?.dxfVersion, isMemoryExhausted: () => isJsHeapNearLimit(), xrefsAsBlocks: true });
        }
        alsoF2d = choice === 'both';
      }
      const lossless = !keepDirty && !notes.length && !snapshotBedit?.dirty;
      const origin: SaveOrigin = { ...target.saveOrigin, copy: !lossless };
      // The user answered the DWG question for this drawing (User Test r2 N1). Its own DWG file, bound by an earlier
      // save or a safe open and never a protected original, takes what DWG loses; with no such file yet the DWG goes to
      // a new file, and the drawing is bound to it. The tab keeps its * until it is saved as .f2d.
      const consented = !lossless && interactive && saveFormat === 'dwg' && askedDwgLoss.current.has(target.tabId) &&
        !forceFormat && !overrideDoc && !keepDirty && !snapshotBedit?.dirty;
      const replaceOwn = consented && !origin.protectExisting && !!(origin.destination?.key || origin.destination?.file) &&
        origin.destination?.name === savedName;
      if (linkedCopy) Object.assign(origin, { copy: true, choose: true, protectExisting: true });
      else if (consented) {
        origin.replaceOwn = true;
        if (!replaceOwn) Object.assign(origin, { choose: true, protectExisting: true });
      }
      // Any other save that loses content is a copy. In a browser with a file picker the user chooses where it goes,
      // as on the desktop, and the copy never replaces an existing drawing. Scripts and host actions keep the download.
      else if (!lossless && interactive && !getTauriInvoke()) Object.assign(origin, { choose: true, protectExisting: true });
      // A protected original (an opened DWG) is saved to a new file the user picks, also when nothing is lost.
      else if (interactive && !getTauriInvoke() && origin.protectExisting) origin.choose = true;
      const direct = (lossless || replaceOwn) && !forceFormat && !overrideDoc && !origin.protectExisting;
      if (direct && !replaceOwn && origin.destination?.key && origin.destination.name === savedName) {
        if (!await verifyDrawingSave(targetDoc, blobToSave, savedName)) {
          const message = trBi("Could not verify the saved drawing. Original unchanged. Use Save As with a new name.", "Den gemte kopi kunne ikke verificeres. Originalen er urørt. Brug Gem som med et nyt navn.", uiLang);
          setFileNotice(message);
          appendLogs([message]);
          target.saveOrigin!.protectExisting = true;
          return false;
        }
      } else if (getTauriInvoke() ? origin.protectExisting || (!lossless && !consented)
        : !!origin.choose && !!origin.protectExisting && lossless && typeof (window as { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function') {
        setFileNotice(trUi(ORIGINAL_PROTECTED, uiLang, 'tekstfejl'));
      }
      // The same test the writer uses to write straight into the bound file, without asking for a place.
      const bound = origin.destination;
      const intoBoundFile = direct && !origin.copy && bound?.name === savedName && Boolean(bound.key || bound.file);
      const saveRes = await downloadBlobFile(blobToSave, savedName, { origin, direct, renewActivation });
      progressExport(saveRes,saveFormat,!!target.example,!!target.dirty);
      if (saveRes.cancelled) {
        setFileNotice(interruptedSave(uiLang, !getTauriInvoke()));
        appendLogs([`Save cancelled ("${savedName}").`]);
        return false;
      }
      if (!saveRes.saved) {
        const msg = saveFailedMessage(savedName, saveRes, uiLang);
        setFileNotice(msg);
        appendLogs([msg]);
        return false;
      }
      supersedeDownloads([target.tabId]);
      recordUsageFileExport(saveFormat);
      notifyDesktopNudgeSaveOrExport();

      const pickedBase = saveRes.path ? basenameFromPath(saveRes.path) : '';
      const confirmedName =
        pickedBase && hasDrawingExtension(pickedBase) && resolveDrawingFileFormat(pickedBase, saveFormat) === saveFormat ? pickedBase : savedName;
      if (confirmedName !== savedName) {
        saveLogs = saveLogs.map((line) => line.replace(`"${savedName}"`, `"${confirmedName}"`));
      }

      // Opening this file again must find this tab: remember the bytes just written, but only when they went into
      // the tab's own file, or to a download that binds the tab to no place. After a save to a newly chosen place
      // the old fingerprint is dropped, so a same-name file in another folder never switches to this tab.
      const contentHash = lossless && (saveRes.via === 'browser' || (intoBoundFile && confirmedName === savedName))
        ? await fileFingerprint(blobToSave) : null;
      if (saveRes.via === 'browser') downloadedNamesRef.current.add(savedName);
      const foreignLine = interactive && saveFormat === 'dwg' ? foreignDwgLine(target) : '';
      const confirmed = saveRes.via !== 'browser' || (lossless && await checkDownload(savedName, closing, {
        numbered, detail: foreignLine, tabId: target.tabId, wholeTab,
        saves: [{ snapshot: target, fileName: confirmedName, confirmed: true, lossless, contentHash }],
        docs: [[target.tabId, targetDoc]],
        progress: target.dirty ? (target.example ? 'exercise' : 'result') : undefined,
      }));
      if (confirmed && saveRes.via==='browser' && target.dirty) progress(target.example?'exercise':'result');
      const settled = settleDrawingSaves([{ snapshot: target, fileName: confirmedName, confirmed, lossless, contentHash }]);
      if (saveRes.via !== 'browser') {
        const live = tabsRef.current.find(t => t.tabId === target.tabId);
        if (consented) {
          // The DWG the user agreed to becomes the drawing's own file (new size and time), never a copy binding.
          const { replaceOwn: _own, choose: _choose, ...written } = origin;
          if (target.saveOrigin && live?.saveOrigin === target.saveOrigin && live.sourceFileName === target.sourceFileName &&
              origin.destination?.name === confirmedName) {
            Object.assign(target.saveOrigin, { ...written, copy: false, protectExisting: false });
            // The tab shows the file that is now open; it keeps its * until saved as .f2d.
            if (confirmedName !== target.sourceFileName) {
              setTabs(prev => prev.map(t => t.tabId === target.tabId && t.sourceFileName === target.sourceFileName
                ? { ...t, sourceFileName: confirmedName } : t));
            }
          }
        } else refreshSaveBinding(target, live, origin, settled, direct, confirmedName);
      }
      if (saveRes.via === 'browser') saveLogs[0] = 'Download started for “' + savedName + '”.';
      const copy = [{ fileName: confirmedName, notices: notes, pendingBlock: !!snapshotBedit?.dirty }];
      const told = paletteTold.current.has(target.tabId);
      const warning = lossless ? '' : copyWarning(copy, uiLang, { snapshot: keepDirty, closing, omitPalette: told });
      // Colors chosen in Desk2D are kept exactly; other programs show the nearest DWG color. Said once per drawing.
      const colorsLine = !told && info.some(isExactPaletteNote) ? othersNearestNote(confirmedName, uiLang) : '';
      if (warning && notes.some(isPalette)) paletteTold.current.add(target.tabId);
      // Opened from another program's DWG: once per drawing, what the new DWG lacks (unless the question said it).
      if (foreignLine) foreignDwgTold.current.add(target.tabId);
      const logged = lossless ? '' : copyWarning(copy, uiLang, { snapshot: keepDirty, closing, log: true });
      const detailLines = [...[...notes, ...info].map(n => saveDetail(n, uiLang)), ...(logged ? [logged] : [])];
      // Put long color/detail lines BEFORE the filename line so the saved file stays visible at the bottom of the CLI.
      appendLogs([...detailLines, ...saveLogs]);
      // fane-stjerne-fortryd: a lossy copy never clears the *; say so with the copy warning (User Test r2 B1).
      if (warning) {
        const where = saveRes.via === 'browser' ? browserDownloadNote(confirmedName, uiLang,
          typeof (window as { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function') + ' ' : '';
        if (colorsLine) paletteTold.current.add(target.tabId);
        const notice = where + warning + (colorsLine ? ' ' + colorsLine : '') + (foreignLine ? ' ' + foreignLine : '') + ' ' + trBi("The tab stays marked * until you save as .f2d.",
          "Fanen forbliver markeret *, indtil du gemmer som .f2d.", uiLang);
        editableCopy.current = { notice, tabId: target.tabId, formats: saveFormat === 'dwg' ? editableCopyFormats(targetDoc, notes) : [] };
        setFileNotice(notice);
      }
      else if (confirmed && !settled) setFileNotice(trBi("Drawing changed while saving. Save again.", "Tegningen blev ændret under gemning. Gem igen.", uiLang) +
        (foreignLine ? ' ' + foreignLine : ''));
      else if (settled && (direct && origin.destination?.key || foreignLine && saveRes.via !== 'browser')) {
        if (colorsLine) paletteTold.current.add(target.tabId);
        // Each sentence ends with its own full stop (User Test r3: "colors.." when both were said).
        setFileNotice([trBi("Saved · ", "Gemt · ", uiLang) + confirmedName + '.', colorsLine, foreignLine].filter(Boolean).join(' ')
          .replace(/\.$/, colorsLine || foreignLine ? '.' : ''));
      }
      else if (settled && colorsLine && saveRes.via !== 'browser') {
        paletteTold.current.add(target.tabId);
        setFileNotice(colorsLine);
      }
      else if (foreignLine && (closing || saveRes.via !== 'browser')) setFileNotice(foreignLine);
      if (alsoF2d) saveF2dAfter(target.tabId);
      // A drawing file keeps the whole drawing; never .f2d: there the packed copies are only kept, not cut.
      if (saveFormat !== 'f2d' && !snapshotBedit) noteNestSavedWhole(target.tabId, targetDoc, !warning);
      return settled;
    });
    },
    [runSave, confirmLinkedDxf, currentTab, defaultDrawingFormat, appendLogs, uiLang, checkDownload, supersedeDownloads, settleDrawingSaves, renewActivation, copyRequiredNotice, openSaveAsFor, requestSaveAs, askDwgLoss, askDxfLoss, saveF2dAfter, foreignDwgLine, noteNestSavedWhole, showSketchDimsForSave],
  );
  saveProjectRef.current = handleSaveProject;

  const handleExportDwg = useCallback(
    // interactive: the DWG button asks first when the copy loses content, as Save does; DWGOUT and scripts only log.
    async (overrideDoc?: CadDocument, interactive = false): Promise<string | false> => {
      const snapshotTab = currentTab;
      const hasOverride = isCadDoc(overrideDoc);
      let targetDoc = snapshotTab.beditSession
        ? snapshotTab.beditSession.savedDoc
        : hasOverride
          ? overrideDoc
          : exportableDoc;
      try {
        let { bytes: dwgBytes, notices: simplifications, info } = serializeDrawingDwg(targetDoc);
        const name = suggestQuickExportFileName({
          docName: targetDoc.name,
          ext: 'dwg',
          openedFileName: snapshotTab.openedSourceFile?.relation === 'split-from' ? null : snapshotTab.openedSourceFile?.name,
          currentTabFileName: snapshotTab.sourceFileName,
          userNamed: snapshotTab.userNamed,
          hasOverrideDoc: hasOverride,
          quickExport: interactive,
        });
        const copyOrigin = quickExportCopyOrigin({
          docName: targetDoc.name,
          openedFileName: snapshotTab.openedSourceFile?.relation === 'split-from' ? null : snapshotTab.openedSourceFile?.name,
          currentTabFileName: snapshotTab.sourceFileName,
          saveOriginId: snapshotTab.saveOrigin?.id,
          userNamed: snapshotTab.userNamed,
          hasOverrideDoc: hasOverride,
          quickExport: interactive,
        });
        let alsoF2d = false;
        if (interactive) {
          const choice = await askDwgLoss(snapshotTab.tabId, simplifications, '', snapshotTab.beditSession || hasOverride ? undefined : targetDoc);
          if (choice === 'cancel') {
            setFileNotice(null);
            appendLogs([`Save cancelled ("${name}").`]);
            return false;
          }
          if (choice === 'convert') {
            targetDoc = showSketchDimsForSave(targetDoc);
            ({ bytes: dwgBytes, notices: simplifications, info } = serializeDrawingDwg(targetDoc));
          }
          alsoF2d = choice === 'both';
        }
        const result = await downloadBlobWithUsage(
          new Blob([dwgBytes as unknown as BlobPart], { type: 'application/octet-stream' }),
          name, 'dwg', undefined, copyOrigin,
        );
        if (!result.saved) {
          const message = result.cancelled ? interruptedSave(uiLang, !getTauriInvoke()) : saveFailedMessage(name, result, uiLang);
          setFileNotice(message);
          appendLogs([message]);
          return false;
        }
        const fileName = result.path ? basenameFromPath(result.path) : name;
        const copy = [{ fileName, notices: simplifications, pendingBlock: !!snapshotTab.beditSession?.dirty }];
        const warning = copyWarning(copy, uiLang);
        const logged = copyWarning(copy, uiLang, { log: true });
        const detailLines = [
          ...(targetDoc.isoLinks?.length ? [isoLinkText('exportPlain')] : []),
          ...[...simplifications, ...info].map(n => saveDetail(n, uiLang)),
          ...(logged ? [logged] : []),
          ...(result.via !== 'browser' ? [trBi('Exported DWG copy · ', 'DWG-kopi gemt · ', uiLang) + fileName] : []),
        ];
        const fb = buildDwgExportFeedback({
          fileName,
          doc: targetDoc,
          version: 'DWG R2000 (AC1015)',
          detailLines,
          warn: Boolean(warning),
          lang: uiLang,
        });
        appendLogs(fb.logLines);
        publishOutcomeRef.current?.({
          cmd: 'DWGOUT',
          summary: fb.summary,
          tone: fb.tone,
          details: fb.details.length ? fb.details : undefined,
          tabId: snapshotTab.tabId,
        }, targetDoc);
        if (warning) editableCopy.current = { notice: warning, tabId: snapshotTab.tabId, formats: editableCopyFormats(targetDoc, simplifications) };
        setFileNotice(warning || null);
        if (alsoF2d) saveF2dAfter(snapshotTab.tabId);
        return fileName;
      } catch (err) {
        const message = trBi('DWG export failed · ', 'DWG-eksport mislykkedes · ', uiLang) + (err as Error).message;
        setFileNotice(message);
        appendLogs([message]);
        return false;
      }
    },
    [exportableDoc, currentTab, appendLogs, downloadBlobWithUsage, uiLang, askDwgLoss, saveF2dAfter, showSketchDimsForSave],
  );

  const handleExportDxf = useCallback(
    // interactive: the DXF button asks first when the copy loses something, as Save does; DXFOUT, scripts and the
    // packed sheets of a nest (a cutting file) do not (dxf-xref-tab-01).
    // extras (nybegynder-emne-01): 'ask' is Laser file (DXF), 'leave-out' the result bar's Save without them; 'keep'
    // writes dimensions and sheets as always and, from the DXF button, says so afterwards.
    async (overrideDoc?: CadDocument, interactive = false, extras: 'keep' | 'ask' | 'leave-out' = 'keep') => {
      const snapshotTab = currentTab;
      const hasOverride = isCadDoc(overrideDoc);
      let targetDoc = currentTab.beditSession
        ? currentTab.beditSession.savedDoc
        : hasOverride
          ? overrideDoc
          : exportableDoc;
      // Keeping dimensions or sheets is never permission to cut an illustration.
      const omitIso = extras !== 'keep' && !!targetDoc.isoLinks?.length;
      if (extras !== 'keep') targetDoc = withoutSurfaceMarks(targetDoc);
      const found = laserFileExtras(targetDoc);
      // A silent laser download uses the same default as Enter, including removal of automatic viewports.
      let leftOut = extras !== 'keep' && hasLaserFileExtras(found);
      const question = extras === 'ask' ? laserQuestion(targetDoc, found) : null;
      let count: LaserCount | undefined;
      if (extras === 'ask') {
        setFileNotice(null);
        setCommandOutcome(null);
        const ids = snapshotTab.beditSession || isCadDoc(overrideDoc) ? EMPTY_ID_SET : snapshotTab.selectedIds;
        const available = laserFileDocument(targetDoc, true, new Set());
        const layers = laserLayerOptions(targetDoc, available);
        // Only a plain drawing without potential open paths can skip the scope question.
        const chooseLayers = layers.length !== 1 || layers[0].name !== '0' || !layers[0].included;
        if (!hasLaserGeometry(available)) {
          setFileNotice(trUi('Draw or open a part first. Make sure its layers are visible and printable.', uiLang, 'app.history'));
          return false;
        }
        if (chooseLayers || ids.size || question || hasPotentialOpenPaths(available)) {
          const answer = await askLaserFile(targetDoc, question, ids, layers, omitIso);
          if (!answer) {
            appendLogs([`Save cancelled ("${targetDoc.name}.dxf").`]);
            return false;
          }
          targetDoc = answer.doc;
          count = answer.count;
          leftOut = !answer.keep && hasLaserFileExtras(found);
        } else {
          targetDoc = available;
        }
      }
      if (extras !== 'keep') targetDoc = laserDxfDocument(targetDoc, !leftOut);
      const inspected = inspectDxfExport(targetDoc, uiLang);
      const { arrayNotice, hasLinkedImages } = inspected;
      let { notes: simplifications, info: dxfInfo, version } = inspected;
      if (arrayNotice) {
        const message = withDxfLossText(arrayNotice, dxfLossQuestion(dxfLosses(targetDoc), uiLang));
        if (!await (hasLinkedImages ? confirmLinkedDxf(snapshotTab.tabId, message) : confirmArrayCopy(message))) return false;
      }
      const name = suggestQuickExportFileName({
        docName: targetDoc.name,
        ext: 'dxf',
        openedFileName: snapshotTab.openedSourceFile?.relation === 'split-from' ? null : snapshotTab.openedSourceFile?.name,
        currentTabFileName: snapshotTab.sourceFileName,
        userNamed: snapshotTab.userNamed,
        hasOverrideDoc: hasOverride,
        quickExport: interactive,
      });
      const copyOrigin = quickExportCopyOrigin({
        docName: targetDoc.name,
        openedFileName: snapshotTab.openedSourceFile?.relation === 'split-from' ? null : snapshotTab.openedSourceFile?.name,
        currentTabFileName: snapshotTab.sourceFileName,
        saveOriginId: snapshotTab.saveOrigin?.id,
        userNamed: snapshotTab.userNamed,
        hasOverrideDoc: hasOverride,
        quickExport: interactive,
      }) ?? (arrayNotice ? { copy: true, protectExisting: hasLinkedImages } : undefined);
      let alsoF2d = false;
      if (interactive && !arrayNotice) {
        const choice = await askDxfLoss(snapshotTab.tabId, targetDoc, extras === 'keep' && !currentTab.beditSession && !isCadDoc(overrideDoc));
        if (choice === 'cancel') {
          setFileNotice(null);
          appendLogs([`Save cancelled ("${name}").`]);
          return false;
        }
        if (choice === 'convert') {
          targetDoc = showSketchDimsForSave(targetDoc);
          const again = inspectDxfExport(targetDoc, uiLang);
          simplifications = again.notes;
          dxfInfo = again.info;
          version = again.version;
        }
        alsoF2d = choice === 'both';
      }
      const dxf = writeDxf(targetDoc, { xrefsAsBlocks: true });
      const result = await downloadBlobWithUsage(new Blob([dxf], { type: 'application/dxf' }), name, 'dxf',
        undefined, copyOrigin);
      if (!result.saved) {
        if (!result.cancelled) setFileNotice(saveFailedMessage(name, result, uiLang));
        return false;
      }
      // graveringsramme-konflikt-01: the Ribbon's DXF is an ordinary drawing file; a drawing prepared for laser gets
      // one short line pointing to the laser file (no new dialog, nothing blocked).
      const laserHint = interactive && extras === 'keep' && isLaserPreparedDoc(targetDoc)
        ? trFmt('This drawing is prepared for laser. This DXF is an ordinary drawing file — save the laser file in {tool}.', { tool: trUi(LASER_STUDIO_LABEL, uiLang) }, uiLang)
        : null;
      if (laserHint) setFileNotice(laserHint);
      const fileName = result.path ? basenameFromPath(result.path) : name;
      const detailLines = [
        ...(targetDoc.isoLinks?.length ? [isoLinkText('exportPlain')] : []),
        ...(laserHint ? [laserHint] : []),
        ...(simplifications.length > 0
          ? [trFmt("DXF export notice (AC1015 compatibility): {v0}. Save as .f2d to keep full Desk2D metadata.", { v0: dxfExportNotes(simplifications, uiLang) }, uiLang)]
          : []),
        ...dxfInfo.map((n) => saveDetail(n, uiLang)),
      ];
      const fb = buildDxfExportFeedback({
        fileName,
        doc: targetDoc,
        version,
        detailLines,
        warn: simplifications.length > 0,
        lang: uiLang,
      });
      // Show the laser guidance and the file receipt together. A second outcome would hide the first.
      const saved = count
        ? trFmt('Laser file saved. Parts: {v0}. Holes: {v1}.', { v0: count.parts, v1: count.holes }, uiLang)
        : leftOut ? trFmt('Saved {v0} without dimensions and sheets.', { v0: fileName }, uiLang) : '';
      const hasExtras = hasLaserFileExtras(found);
      const copy = interactive && extras === 'keep' ? laserDxfDocument(targetDoc, false) : undefined;
      const unused = copy && (copy.layers.length < targetDoc.layers.length || Object.keys(copy.blocks).length < Object.keys(targetDoc.blocks).length);
      const offer = !saved && interactive && extras === 'keep' && (hasExtras || unused);
      const guidance = offer && hasExtras
        ? `${laserExtrasText(found, uiLang)} ${trUi('A laser or cutting program may cut them as lines. Leave them out for a laser file.', uiLang)}`
        : saved;
      const label = (lang: AppLanguage) => unused ? lcText(LC_STUDIO.laserCopy, lang) : trUi('Save without them', lang);
      appendLogs(saved ? [saved, ...fb.logLines] : fb.logLines);
      publishOutcomeRef.current?.({
        cmd: 'DXFOUT',
        summary: guidance ? `${fb.summary} ${guidance}` : fb.summary,
        tone: offer && fb.tone === 'success' ? 'info' : fb.tone,
        details: fb.details.length ? fb.details : undefined,
        tabId: snapshotTab.tabId,
        extraAction: offer ? {
          label: label(uiLang), labelForLang: label, tone: 'primary', testId: 'outcome-dxf-without-extras-btn',
          onClick: () => { setCommandOutcome(null); saveLaserCopyRef.current(false); },
        } : undefined,
      }, targetDoc);
      if (alsoF2d) saveF2dAfter(snapshotTab.tabId);
      if (omitIso) setFileNotice(isoCutNotice(uiLang));
      return fileName;
    },
    [exportableDoc, currentTab, appendLogs, uiLang, confirmLinkedDxf, confirmArrayCopy, downloadBlobWithUsage, askDxfLoss, saveF2dAfter, askLaserFile, laserExtrasText, showSketchDimsForSave],
  );

  // billede-i-dxf-01: a picture file whose name a placeholder links to (a file's IMAGE) shows it in every such
  // placeholder of the drawing instead of being placed as a new picture. When the drawing links the same filename on
  // multiple different paths, a bare filename never guesses and shows the ambiguity notice instead.
  const fillLinkedPicture = useCallback((file: File): boolean => {
    const filePath = filePathOf(file);
    const wanted = pictureFileKey(filePath);
    if (!missingImageFiles(doc).some((n) => pictureFileKey(n) === wanted)) return false;
    const match = matchLinkedImageTarget(doc, filePath);
    if (match.kind === 'ambiguous') {
      const note = formatUi(tUi('imageLink.openTwice', uiLang), { names: imageFileName(filePath) });
      setFileNotice(note);
      appendLogs([note]);
      return true;
    }
    if (match.kind === 'none') return false;
    void readPictureDataUrl(file).then((dataUrl) => {
      if (!dataUrl) return;
      const res = fillLinkedImages(doc, filePath, dataUrl);
      if (!res.filled) {
        if (res.ambiguous) {
          const note = formatUi(tUi('imageLink.openTwice', uiLang), { names: imageFileName(filePath) });
          setFileNotice(note);
          appendLogs([note]);
        }
        return;
      }
      commitDocChange((d) => fillLinkedImages(d, filePath, dataUrl).doc, true, { undoLabel: 'Image Underlay' });
      const note = formatUi(tUi(res.filled === 1 ? 'imageLink.found.one' : 'imageLink.found.many', uiLang), { n: res.filled, file: imageFileName(filePath) });
      setFileNotice(note);
      appendLogs([note]);
    });
    return true;
  }, [doc, commitDocChange, appendLogs, uiLang]);

  // billede-placering-01: a picture or PDF underlay is placed with the mouse like a block (engine/underlayPlacement.ts).
  // One chosen or dropped while another waits on the cursor is placed after it.
  const startUnderlayPlacement = useCallback((cmd: UnderlayCommand, template: UnderlayTemplate) => {
    setActiveCommand((cur) => (cur?.name === cmd && isUnderlayPlacement(cur) ? queueUnderlayPlacement(cur, template) : createUnderlayPlacementState(cmd, template, doc)));
  }, [doc]);

  const handleAttachImageFile = useCallback(
    (file: File) => {
      if (getAppUpdateState().status === 'installing') return;
      if (fillLinkedPicture(file)) return;
      if (doc.activeSpace !== 'model') {
        const layoutName = doc.layouts.find((l) => l.id === doc.activeSpace)?.name ?? 'Paper Space';
        appendLogs([
          `Paper Space is active ("${layoutName}"): IMAGEATTACH targets Model Space geometry. Switch to Model Space (click "Model") first.`,
        ]);
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        if (getAppUpdateState().status === 'installing') return;
        const rawDataUrl = String(reader.result || '');
        if (!rawDataUrl) return;
        const img = new Image();
        img.onload = () => {
          if (getAppUpdateState().status === 'installing') return;
          // Normalize WebP/GIF/BMP/SVG attachments to PNG data URLs so Vector PDF export embeds every browser-attached image!
          let finalDataUrl = rawDataUrl;
          if (!/^image\/(png|jpe?g)$/i.test(file.type) && img.naturalWidth > 0 && img.naturalHeight > 0) {
            try {
              const off = document.createElement('canvas');
              off.width = img.naturalWidth;
              off.height = img.naturalHeight;
              const octx = off.getContext('2d');
              if (octx) {
                octx.drawImage(img, 0, 0);
                const pngUrl = off.toDataURL('image/png');
                if (pngUrl.startsWith('data:image/png')) finalDataUrl = pngUrl;
              }
            } catch {
              // Keep original data URL if canvas transcode is unavailable
            }
          }
          // The height keeps the pixel ratio exactly; a rounded height stretched the picture (billede-underlag-01).
          const worldW = Math.max(50, Math.round(320 / Math.max(doc.camera.zoom, 0.05)));
          const worldH = imageHeightForWidth(worldW, img.naturalWidth, img.naturalHeight);
          const ent: ImageEntity = {
            ...makeBaseProps(doc),
            type: 'image',
            position: { x: 0, y: 0 },
            width: worldW,
            height: worldH,
            rotation: 0,
            opacity: 0.85,
            dataUrl: finalDataUrl,
            name: file.name,
          };
          // billede-placering-01: the picture hangs on the cursor; it enters the drawing on the click that sets its size.
          startUnderlayPlacement('IMAGEATTACH', ent);
          recordUsageFileOpen('image');
        };
        img.onerror = () => {
          appendLogs([`IMAGEATTACH error: Could not decode image "${file.name}".`]);
        };
        img.src = rawDataUrl;
      };
      reader.readAsDataURL(file);
    },
    [doc, startUnderlayPlacement, appendLogs, fillLinkedPicture],
  );

  const handleExportSvg = useCallback(
    async (overrideDoc?: CadDocument, svgChoice?: SvgFileOptions, interactive = false): Promise<string | false> => {
      const snapshotTab = currentTab;
      const hasOverride = isCadDoc(overrideDoc);
      const targetDoc = snapshotTab.beditSession
        ? snapshotTab.beditSession.savedDoc
        : hasOverride
          ? overrideDoc
          : exportableDoc;
      const choice = svgChoice ?? { purpose: readSvgPurpose(), textToLines: readSvgTextToLines() };
      const { svg, notices, text, omitIso } = buildSvgFile(targetDoc, choice, uiLang);
      const cutFile = choice.purpose === 'cut' || hasNestedParts(targetDoc);
      const name = suggestQuickExportFileName({
        docName: targetDoc.name,
        ext: 'svg',
        openedFileName: snapshotTab.openedSourceFile?.relation === 'split-from' ? null : snapshotTab.openedSourceFile?.name,
        currentTabFileName: snapshotTab.sourceFileName,
        userNamed: snapshotTab.userNamed,
        hasOverrideDoc: hasOverride,
        quickExport: interactive,
      });
      const copyOrigin = quickExportCopyOrigin({
        docName: targetDoc.name,
        openedFileName: snapshotTab.openedSourceFile?.relation === 'split-from' ? null : snapshotTab.openedSourceFile?.name,
        currentTabFileName: snapshotTab.sourceFileName,
        saveOriginId: snapshotTab.saveOrigin?.id,
        userNamed: snapshotTab.userNamed,
        hasOverrideDoc: hasOverride,
        quickExport: interactive,
      });
      const result = await downloadBlobWithUsage(new Blob([svg], { type: 'image/svg+xml' }), name, 'svg', undefined, copyOrigin);
      if (!result.saved) {
        if (!result.cancelled) setFileNotice(saveFailedMessage(name, result, uiLang));
        return false;
      }
      const fileName = result.path ? basenameFromPath(result.path) : name;
      // An SVG goes to cutters as it is, so PDF underlays are left out (underlag-i-dxf-01): say so, next to the
      // construction-line and text notices.
      const underlays = pdfUnderlaysInDrawing(targetDoc);
      const underlayLine = underlays.count ? formatUi(tUi(underlays.count === 1 ? 'pdfUnderlayLoss.svg.one' : 'pdfUnderlayLoss.svg.many', uiLang),
        { n: underlays.count, names: underlays.names.join(', ') }) : '';
      // Text a cutter will not cut is said where the user looks, not only in the history.
      const noticeLine = [omitIso, underlayLine, text].filter(Boolean).join(' ');
      if (noticeLine) setFileNotice(noticeLine);
      const fb = buildSvgExportFeedback({
        fileName,
        doc: targetDoc,
        cutFile,
        detailLines: [
          ...notices.map((notice) => 'SVGOUT: ' + notice),
          ...(underlayLine ? [underlayLine] : []),
        ],
        warn: Boolean(underlayLine || text),
        lang: uiLang,
      });
      appendLogs(fb.logLines);
      publishOutcomeRef.current?.({
        cmd: 'SVGOUT',
        summary: fb.summary,
        tone: fb.tone,
        details: fb.details.length ? fb.details : undefined,
        tabId: snapshotTab.tabId,
      }, targetDoc);
      return fileName;
    },
    [exportableDoc, currentTab, appendLogs, downloadBlobWithUsage, uiLang],
  );

  /**
   * Export with the mouse (Ribbon, File menu). When the drawing holds both the nested originals and their packed
   * copies, ask once: Sheets only (recommended) writes a separate file of the packed parts; the drawing is unchanged.
   */
  /**
   * Export from the Ribbon, File menu, Plot, WBLOCK of the whole drawing and the typed DXFOUT/DWGOUT/SVGOUT. When the
   * drawing holds both the nested originals and their packed copies, ask: Sheets only (recommended) writes a separate
   * file of the packed parts; the drawing is unchanged. `run` returns false when nothing was written, or the file name.
   * `cmd` names a typed command: without a question it still warns as before. `preset` is the answer the user already
   * gave in a dialog that shows the choice itself (Plot PDF): then nothing is asked.
   */
  const exportWithNestChoice = useCallback(
    async (ext: 'dxf' | 'dwg' | 'svg' | 'pdf', run: (sheetsDoc?: CadDocument) => unknown, cmd?: string, preset?: 'sheets' | 'whole') => {
      const tab = currentTab;
      const info = tab.beditSession ? undefined : inspectNestExport(tab.doc);
      if (!info?.ask) {
        if (cmd && info?.doubled) appendLogs([`${cmd}: ${nestExportWarning(uiLang)}`]);
        await run();
        return;
      }
      const choice = preset ?? (await chooseNestExport(tab.tabId, info));
      if (choice === 'cancel') return;
      // An answer given in the dialog counts like one given to the question (Batch then keeps Sheets only as well).
      if (preset === 'sheets') nestExportAnswers.current.set(tab.tabId, { key: info.key, choice: preset });
      // Plot saves its page setup to the layout first: only a change of the geometry stops the export.
      const live = tabsRef.current.find((t) => t.tabId === tab.tabId);
      if (!live || live.doc.entities !== tab.doc.entities || live.beditSession) {
        setFileNotice(trBi("Drawing changed. Check it before saving.", "Tegningen er ændret. Kontrollér den før gemning.", uiLang));
        return;
      }
      if (choice === 'whole') {
        await run();
        // The user chose it, so no notice; the log still says what the file holds (User Test R1 B4).
        if (info.doubled) appendLogs([`${cmd ? `${cmd}: ` : ''}${nestExportWarning(uiLang)}`]);
        return;
      }
      if (ext !== 'pdf' && blockStaleSheetKerf(tab.tabId, live.doc)) return;
      const sheets = nestSheetsOnlyDoc(live.doc, '_sheets', { forPlot: ext === 'pdf' });
      const file = ext === 'pdf' ? sheets : checkedSheetFile(sheets, ext === 'dxf' || ext === 'dwg');
      if (!file) return;
      const written = await run(file);
      if (written === false) return;
      appendLogs([nestSheetsExportedLog(typeof written === 'string' ? written : `${sheets.name}.${ext}`, info, uiLang)]);
      // What the cutting file leaves out, by layer, stays on screen until the user closes it (svg-skaerefil-lag-01).
      const leftOut = ext === 'pdf' ? '' : nestSheetsLeftOutNotice(info, uiLang);
      if (leftOut) {
        nestLeftOutNotice.current = leftOut;
        setFileNotice(leftOut);
      }
    },
    [currentTab, chooseNestExport, appendLogs, uiLang, blockStaleSheetKerf, checkedSheetFile],
  );

  // Read the live drawing after Apply has committed. Retain the usual nesting and laser-file choices.
  saveLaserCopyRef.current = (ask) => {
    void exportWithNestChoice('dxf', (sheets) => handleExportDxf(sheets, ask && !sheets, ask ? 'ask' : 'leave-out'));
  };

  // Export SVG (Ribbon, File menu, typed SVGOUT): first what the file is for (svg-folie-uden-ark-01), then as before.
  // After NEST the file is a cutting file already and the Sheets-only question follows at once.
  const [svgExportAsk, setSvgExportAsk] = useState<{ tabId: string; cmd?: string } | null>(null);
  const askSvgExport = useCallback((cmd?: string) => {
    const tab = currentTab;
    const target = tab.beditSession ? tab.beditSession.savedDoc : tab.doc;
    if (hasNestedParts(target)) {
      void exportWithNestChoice('svg', (sheets) => handleExportSvg(sheets, { purpose: 'view' }, !sheets && !cmd), cmd);
      return;
    }
    setSvgExportAsk({ tabId: tab.tabId, cmd });
  }, [currentTab, exportWithNestChoice, handleExportSvg]);
  const confirmSvgExport = useCallback((choice: { purpose: 'view' | 'cut'; textToLines: boolean }) => {
    const ask = svgExportAsk;
    setSvgExportAsk(null);
    if (!ask) return;
    writeSvgPurpose(choice.purpose);
    writeSvgTextToLines(choice.textToLines);
    if (currentTab.tabId !== ask.tabId) return;
    void exportWithNestChoice('svg', (sheets) => handleExportSvg(sheets, choice, !sheets && !ask.cmd), ask.cmd);
  }, [svgExportAsk, currentTab.tabId, exportWithNestChoice, handleExportSvg]);
  const closeSvgExport = useCallback(() => setSvgExportAsk(null), []);
  // Counted only while a dialog shows it: Text to Lines runs over every text object.
  const svgAskDoc = svgExportAsk ? (currentTab.beditSession ? currentTab.beditSession.savedDoc : currentTab.doc) : null;
  const svgExportText = useMemo(() => (svgAskDoc ? svgTextInDrawing(svgAskDoc) : { lines: 0, kept: 0 }), [svgAskDoc]);

  /** One click after NEST: the packed parts only, as DXF. No question: the choice is the button. */
  const exportNestSheetsDxf = useCallback(async () => {
    const tab = currentTab;
    if (tab.beditSession) return;
    const info = inspectNestExport(tab.doc);
    if (info.packedParts === 0) return;
    if (blockStaleSheetKerf(tab.tabId, tab.doc)) return;
    const sheets = checkedSheetFile(nestSheetsOnlyDoc(tab.doc, '_sheets', { stripLayouts: true }), true);
    if (!sheets) return;
    if (!(await handleExportDxf(sheets))) return;
    appendLogs([nestSheetsExportedLog(`${sheets.name}.dxf`, info, uiLang)]);
    const leftOut = nestSheetsLeftOutNotice(info, uiLang);
    if (leftOut) {
      nestLeftOutNotice.current = leftOut;
      setFileNotice(leftOut);
    }
  }, [currentTab, handleExportDxf, appendLogs, uiLang, blockStaleSheetKerf, checkedSheetFile]);

  const saveLayout = (cfg: LayoutConfig) => {
    // An explicit sheet change is its own undo step and is named in the
    // history, so Ctrl+Z never folds it into an unrelated earlier edit. Unchanged sheets commit nothing.
    const prev = doc.layouts.find((l) => l.id === cfg.id);
    const keys = new Set([...Object.keys(prev ?? {}), ...Object.keys(cfg)]) as Set<keyof LayoutConfig>;
    if (prev && [...keys].every((k) => JSON.stringify(prev[k]) === JSON.stringify(cfg[k]))) return;
    commitDocChange(
      (d) => ({
        ...d,
        layouts: d.layouts.length ? d.layouts.map((l) => (l.id === cfg.id ? cfg : l)) : [cfg],
      }),
      true,
      { undoLabel: `Sheet "${cfg.name}" (${cfg.paperSize})` },
    );
    appendLogs([
      trFmt('PLOT: Sheet "{name}" saved ({paper}, {scale}). Undo (Ctrl+Z) restores the previous sheet.', {
        name: cfg.name,
        paper: cfg.paperSize,
        scale: formatPlotScaleLabel(cfg, uiLang),
      }, uiLang),
    ]);
  };
  // `shown` false: the notice waits in line behind a notice that needs an answer first (see the effect after
  // floatingQueueBusy), so it never replaces the question whether a download finished.
  const [pdfSheetUpdate, setPdfSheetUpdate] = useState<{
    tabId: string; notice: string; before: LayoutConfig; after: LayoutConfig; shown: boolean;
  } | null>(null);
  const handleExportPdf = useCallback(
    (layout: LayoutConfig, overrideDoc?: CadDocument, plotArea?: PlotAreaChoice, update?: LayoutConfig, names?: { footer?: string; fileSheet?: string }, scriptFileName?: string) => {
      // Unified with PUBLISH: full v3 entities (GD&T, Regions, Gradients, ArcText, XREFs), MVIEW, paperEntities, FIELD & .ctb!
      const targetDoc = isCadDoc(overrideDoc) ? overrideDoc : exportableDoc;
      // Objects only on Plot-off (DEFPOINTS), hidden or frozen layers: say why and what to do instead of an empty sheet.
      if (sheetPrintsNothing(targetDoc, layout, plotArea)) {
        const notice = nothingToPrintText(uiLang);
        nothingToPrintNotice.current = notice;
        setFileNotice(notice);
        appendLogs([nothingToPrintLine('PLOT')]);
        return false;
      }
      const tileGrid = layout.tiledPrint
        ? computeTiledPdfGrid(targetDoc, {
            paperSize: layout.paperSize,
            orientation: layout.orientation,
            scale: layout.tileScale && layout.tileScale > 0 ? layout.tileScale : layout.scale > 0 ? layout.scale : 1,
            overlapMm: layout.tileOverlapMm ?? 10,
            plotArea,
          })
        : null;
      let pdfBytes: ReturnType<typeof exportDocumentToPdf>;
      try {
        pdfBytes = exportDocumentToPdf(targetDoc, layout, { lang: uiLang, plotArea, sheetName: names?.footer });
      } catch (err) {
        notePdfExportOutcome('failed');
        throw err;
      }
      const pdfNotices = summarizePdfExportSimplifications(targetDoc);
      const fit = layout.scale === 0 && !layout.tiledPrint && !layout.viewports?.length
        ? plotScalesForLayout(targetDoc, layout, plotArea)[0]?.scale : undefined;
      const fitScale = fit && fit < 1 ? fit : undefined;
      const tabId = currentTab.tabId;
      let usedSignatures = usedPdfNamesRef.current.get(tabId);
      if (!usedSignatures) {
        usedSignatures = new Map<string, string>();
        usedPdfNamesRef.current.set(tabId, usedSignatures);
      }
      const fileName = scriptFileName ?? buildPlotPdfFileName({
        docName: targetDoc.name,
        layout,
        fitScale,
        plotArea,
        tileGrid,
        sheet: names?.fileSheet,
        lang: uiLang,
        usedSignatures,
      });
      void downloadBlobWithUsage(
        new Blob([pdfBytes as unknown as BlobPart], { type: 'application/pdf' }),
        fileName,
        'pdf',
        'plot',
      ).then(({ saved }) => {
        // -PLOT in a script leaves the Plot dialog's remembered choices alone (Save changes to page setup = No).
        if (!saved || scriptFileName) return;
        if (!targetDoc.layouts.length) return plotMemoryHandle.setModelOutput(layout);
        if (!update || currentTabIdRef.current !== currentTab.tabId) return;
        const before = exportableDoc.layouts.find(l => l.id === update.id);
        if (!before || !tabsRef.current.find(t => t.tabId === currentTab.tabId)?.doc.layouts.includes(before)) return;
        const notice = trUi('This PDF uses different settings from the sheet.', uiLang);
        const waits = floatingQueueBusyRef.current;
        setPdfSheetUpdate({ tabId: currentTab.tabId, notice, before, after: update, shown: !waits });
        if (!waits) setFileNotice(notice);
      });
      const fb = buildPdfExportFeedback({
        fileName,
        layout,
        fitScale,
        plotArea,
        tileGrid,
        doc: targetDoc,
        detailLines: pdfNotices.length > 0 ? [`PDF export notice: ${pdfNotices.join('; ')}.`] : [],
        lang: uiLang,
      });
      appendLogs(fb.logLines);
      publishOutcomeRef.current?.({
        cmd: layout.tiledPrint ? 'TILEDPLOT' : 'PLOT',
        summary: fb.summary,
        tone: fb.tone,
        details: fb.details.length ? fb.details : undefined,
        tabId,
      }, targetDoc);
      return fileName;
    },
    [exportableDoc, appendLogs, uiLang, downloadBlobWithUsage, plotMemoryHandle, currentTab.tabId],
  );
  // bank-f-054 rest: Plot / PDF after NEST asks like Export DXF (a PDF can go to a laser too).
  const handleExportPdfWithNestChoice = useCallback(
    (layout: LayoutConfig, nestChoice?: 'sheets' | 'whole', plotArea?: PlotAreaChoice, update?: LayoutConfig, names?: { footer?: string; fileSheet?: string }) =>
      void exportWithNestChoice('pdf', (sheets) => handleExportPdf(layout, sheets, plotArea, update, names), undefined, nestChoice),
    [exportWithNestChoice, handleExportPdf],
  );

  const handleExportPng = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.toBlob((blob) => {
      if (!blob) return;
      void downloadBlobWithUsage(blob, `${doc.name}.png`, 'png');
      appendLogs([`Exported viewport snapshot "${doc.name}.png".`]);
    }, 'image/png');
  }, [doc.name, appendLogs]);

  // eTransmit & templates open Package & Export (visible options + visible result, AGENTS.md §7.3).
  const handleExportETransmit = useCallback(() => {
    openModal('package', 'etransmit');
  }, [openModal]);

  const handleSaveTemplate = useCallback(() => {
    openModal('package', 'template');
  }, [openModal]);

  const fileTabSummaries = useMemo<FileTabSummary[]>(
    () =>
      tabs.map((t, index) => ({
        tabId: t.tabId,
        index,
        docName: t.doc.name,
        displayFileName: t.sourceFileName ?? formatDrawingFileName(t.doc.name, defaultDrawingFormat),
        entityCount: (t.beditSession ? t.beditSession.savedDoc : t.doc).entities.length,
        layoutCount: Math.max(1, (t.beditSession ? t.beditSession.savedDoc : t.doc).layouts?.length ?? 1),
        dirty: Boolean(t.dirty || t.beditSession?.dirty),
        beditBlockName: t.beditSession?.blockName ?? null,
      })),
    [tabs, defaultDrawingFormat],
  );

  const tabLabels = useMemo(() => drawingTabLabels(fileTabSummaries), [fileTabSummaries]);
  const batchTabs = useMemo(() => dialog === 'batchExport'
    ? fileTabSummaries.map((summary, i) => {
      const source = batchSource(tabs[i]);
      return { ...summary, source: { ...source, modelOutput: plotMemory.modelOutput(source) } };
    })
    : [], [dialog, fileTabSummaries, tabs, plotMemory]);

  const dirtyTabCount = useMemo(
    () => fileTabSummaries.reduce((acc, t) => acc + (t.dirty ? 1 : 0), 0),
    [fileTabSummaries],
  );

  const closableSavedTabCount = useMemo(() => {
    if (fileTabSummaries.length <= 1) return 0;
    return fileTabSummaries.reduce((acc, t) => acc + (t.dirty ? 0 : 1), 0);
  }, [fileTabSummaries]);

  const closeTabActionsRef = useRef<{
    closeActive: () => void;
    closeOthers: () => void;
    closeAll: () => void;
  }>({
    closeActive: () => undefined,
    closeOthers: () => undefined,
    closeAll: () => undefined,
  });

  const handleSaveTabByIndex = useCallback((index: number) => {
    const tab = tabsRef.current[index];
    if (tab) void handleSaveProject(undefined, false, undefined, tab, false, true);
  }, [handleSaveProject]);

  const [saveAsBusy, setSaveAsBusy] = useState(false);
  const saveAsBusyRef = useRef(false);
  /** The tab Save As was opened for (by id, so closing or reordering tabs meanwhile cannot retarget it). */
  const saveAsTab = dialog === 'saveAs' ? tabs.find((tab) => tab.tabId === saveAsTabId) : undefined;
  const saveAsSvgDoc = saveAsTab ? (saveAsTab.beditSession ? saveAsTab.beditSession.savedDoc : saveAsTab.doc) : null;
  // The text named under SVG for a cutter or plotter (svg-folie-uden-ark-01), counted while the dialog is open.
  const saveAsSvgText = useCallback(() => (saveAsSvgDoc ? svgTextInDrawing(saveAsSvgDoc) : { lines: 0, kept: 0 }), [saveAsSvgDoc]);
  const saveAsDoc = saveAsTab?.beditSession?.savedDoc ?? saveAsTab?.doc;
  const saveAsArrayNotice = useMemo(() => saveAsDoc && inspectDxfExport(saveAsDoc, uiLang).arrayNotice, [saveAsDoc, uiLang]);
  const saveAsFormat = resolveDrawingFileFormat(saveAsTab?.sourceFileName, defaultDrawingFormat);

  const handleOpenSaveAs = useCallback(
    (tabIdx?: number) => {
      const target = tabsRef.current[typeof tabIdx === 'number' ? tabIdx : safeIdx];
      if (target) openSaveAsFor(target.tabId);
    },
    [safeIdx, liveTabIdsKey, openSaveAsFor],
  );

  const handleSaveAsConfirm = useCallback(
    async (baseName: string, format: SaveAsFormat, renameActiveTab: boolean, copy2018 = false, svgChoice?: SvgFileOptions) => {
      const openSeq = saveAsOpenSeqRef.current;
      // False once the user closed this dialog (and maybe opened another one, e.g. for another tab).
      const isOwnDialogOpen = () => dialogRef.current === 'saveAs' && saveAsOpenSeqRef.current === openSeq;
      let settledTarget = false;
      let started = false;
      try {
        await runSave(async () => {
          started = true;
          const isClosingSaveAs = Boolean(saveAsPromptRef.current && saveAsPromptRef.current.seq === openSeq && saveAsPromptRef.current.closing);
          const targetTab = saveAsTabId ? tabsRef.current.find((t) => t.tabId === saveAsTabId) : undefined;
          if (!targetTab) {
            setDialog(null);
            // Only a tab that was there and is gone now was closed; anything else saved nothing for another reason.
            appendLogs([saveAsTabId ? 'SAVEAS cancelled. The drawing was closed.' : 'SAVEAS cancelled. No drawing was chosen, so nothing was saved.']);
            return;
          }
          let targetDoc = targetTab.beditSession ? targetTab.beditSession.savedDoc : targetTab.doc;
          const savedTabId = targetTab.tabId;
          // A failure goes into this dialog while it is open, otherwise to a notice the user will see.
          const reportSaveAsFailure = (msg: string) => {
            if (isOwnDialogOpen()) setSaveAsError(msg);
            else setFileNotice(msg);
          };
          if (saveAsBusyRef.current) return;
          saveAsInFlightSeqRef.current = openSeq;
          const dxf = format === 'dxf' ? inspectDxfExport(targetDoc, uiLang) : undefined;
          const arrayNotice = dxf?.arrayNotice;
          if (arrayNotice) {
            const message = withDxfLossText(arrayNotice, dxfLossQuestion(dxfLosses(targetDoc), uiLang));
            const accepted = await (dxf.hasLinkedImages ? confirmLinkedDxf(savedTabId, message) : confirmArrayCopy(message));
            if (!accepted || !isOwnDialogOpen()) return;
          }
      const tooLargeFailure = (err: unknown) => {
        const msg = isSaveTooLargeError(err)
          ? saveTooLargeMessage(`${sanitizeDrawingBaseName(baseName, 'Drawing1')}.${format}`, uiLang)
          : trFmt("Could not save: {v0}", { v0: (err as Error).message }, uiLang);
        reportSaveAsFailure(msg);
        appendLogs([isSaveTooLargeError(err) ? saveTooLargeLogLine(msg, err) : `SAVEAS error: ${(err as Error).message}`]);
      };
      // Serializing stays inside this dialog (busy), so "too large" can be shown here and another format chosen.
      saveAsBusyRef.current = true;
      setSaveAsBusy(true);
      setSaveAsError(null);
      let serialized: Awaited<ReturnType<typeof serializeDrawingBlobForFormat>>;
      try {
        await freeMemoryBeforeLargeSave();
        if (copy2018 && format === 'dwg') {
          const bytes = await dwg2018Copy(targetDoc, getTauriInvoke(), uiLang);
          const mimeType = 'application/octet-stream';
          serialized = { fileName: baseName + '.dwg', format, mimeType,
            blob: new Blob([bytes as BlobPart], { type: mimeType }), notices: summarizeDxfExportSimplifications(targetDoc, uiLang) };
          if (!isOwnDialogOpen()) return;
        } else {
          if (format === 'svg' && svgChoice) {
            writeSvgPurpose(svgChoice.purpose ?? 'view');
            writeSvgTextToLines(Boolean(svgChoice.textToLines));
          }
          serialized = await serializeDrawingBlobForFormat(targetDoc, format, baseName, {
            lang: uiLang,
            svg: format === 'svg' ? svgChoice : undefined,
            isMemoryExhausted: () => isJsHeapNearLimit(),
          });
        }
      } catch (err) {
        progressExport({saved:false,cancelled:false,via:'',tooLargeBytes:isSaveTooLargeError(err)?1:undefined},format,!!targetTab.example);
        tooLargeFailure(err);
        return;
      } finally {
        saveAsBusyRef.current = false;
        setSaveAsBusy(false);
      }
      if (getTauriInvoke() && serialized.blob.size > desktopSaveLimit(serialized.fileName)) {
        progressExport({saved:false,cancelled:false,via:'',tooLargeBytes:serialized.blob.size},format,!!targetTab.example);
        const msg = saveFailedMessage(serialized.fileName, { tooLargeBytes: serialized.blob.size }, uiLang);
        reportSaveAsFailure(msg);
        appendLogs([msg]);
        return;
      }
      // Asked before the file is written. Cancel keeps this dialog open with the user's choices.
      let alsoF2d = false;
      if (format === 'dwg' && !copy2018) {
        const choice = await askDwgLoss(savedTabId, serialized.notices, foreignDwgLine(targetTab), targetTab.beditSession ? undefined : targetDoc);
        if (choice === 'cancel') return;
        alsoF2d = choice === 'both';
        if (choice === 'convert') {
          targetDoc = showSketchDimsForSave(targetDoc);
          serialized = await serializeDrawingBlobForFormat(targetDoc, format, baseName, { lang: uiLang, isMemoryExhausted: () => isJsHeapNearLimit() });
        }
      }
      if (format === 'dxf' && !arrayNotice) {
        const choice = await askDxfLoss(savedTabId, targetDoc, !targetTab.beditSession);
        if (choice === 'cancel') return;
        alsoF2d = choice === 'both';
        if (choice === 'convert') {
          targetDoc = showSketchDimsForSave(targetDoc);
          serialized = await serializeDrawingBlobForFormat(targetDoc, format, baseName, { lang: uiLang, isMemoryExhausted: () => isJsHeapNearLimit() });
        }
      }
      // The desktop Save dialog (or the download) takes over: close this dialog so the user can keep working
      // while the file is written. A later failure shows as a notice.
      if (isOwnDialogOpen()) {
        setDialog(null);
        setRenameTabId(null);
      }
      try {
        // A copy under another name keeps the drawing's own folder for its next save.
        const associate = !copy2018 && renameActiveTab && !serialized.notices.length && !targetTab.beditSession?.dirty &&
          (format === 'dwg' || format === 'dxf' || format === 'f2d');
        const origin = { ...targetTab.saveOrigin, copy: !associate, choose: true, dxfVersion: undefined };
        if (arrayNotice) origin.protectExisting = true;
        const res = await downloadBlobWithUsage(serialized.blob, serialized.fileName, format, undefined, origin, !!targetTab.example);
        if (res.cancelled) {
          setFileNotice(interruptedSave(uiLang, !getTauriInvoke()));
          appendLogs([`SAVEAS cancelled ("${serialized.fileName}").`]);
          return;
        }
        if (!res.saved) {
          const msg = saveFailedMessage(serialized.fileName, res, uiLang);
          reportSaveAsFailure(msg);
          appendLogs([msg]);
          return;
        }
        if (associate) supersedeDownloads([savedTabId]);
        const isNativeEditable = format === 'dwg' || format === 'dxf' || format === 'f2d';
        // The name picked in the desktop Save dialog wins over the one typed here, as for Ctrl+S.
        const pickedBase = res.path ? basenameFromPath(res.path) : '';
        const confirmedName =
          isNativeEditable && pickedBase && hasDrawingExtension(pickedBase) && resolveDrawingFileFormat(pickedBase, format) === format
            ? pickedBase
            : serialized.fileName;
        const confirmedBase = confirmedName === serialized.fileName ? baseName : confirmedName.replace(/\.[^.]+$/, '');
        const receipt: DrawingSave = {
          snapshot: targetTab, fileName: confirmedName, confirmed: true, lossless: associate,
          // A download has no bound folder. A picker may have moved the drawing to a different folder.
          contentHash: associate && res.via === 'browser' ? await fileFingerprint(serialized.blob) : null,
        };
        const foreignLine = format === 'dwg' && !copy2018 ? foreignDwgLine(targetTab) : '';
        const confirmed = res.via !== 'browser' || (associate && await checkDownload(serialized.fileName, isClosingSaveAs, {
          tabId: savedTabId, detail: foreignLine, saves: [receipt], docs: [], renameBase: confirmedBase, progress: targetTab.example ? 'exercise' : 'result',
        }));
        if (confirmed && res.via==='browser') progress(targetTab.example?'exercise':'result');
        const copy = [{ fileName: confirmedName, notices: serialized.notices, pendingBlock: !!targetTab.beditSession?.dirty }];
        const lossy = copyWarning(copy, uiLang, { omitPalette: paletteTold.current.has(savedTabId) });
        if (lossy && serialized.notices.some(isPalette)) paletteTold.current.add(savedTabId);
        // A lossy copy never takes over the tab, even when "Update this tab" was ticked: say which tab keeps everything.
        const keptTab = lossy && renameActiveTab && !associate
          ? ' ' + trFmt("This tab stays \"{v0}\", so nothing is lost. {v1} is a copy.", {
            v0: targetTab.sourceFileName ?? formatDrawingFileName(targetTab.doc.name, defaultDrawingFormat), v1: confirmedName }, uiLang)
          : '';
        // A plain browser download says where the file went.
        const where = res.via === 'browser' ? browserDownloadNote(serialized.fileName, uiLang,
          typeof (window as { showSaveFilePicker?: unknown }).showSaveFilePicker === 'function') : '';
        // Opened from another program's DWG: once per drawing, what the new DWG lacks (unless the question said it).
        if (foreignLine) foreignDwgTold.current.add(savedTabId);
        const warning = lossy ? (where ? where + ' ' : '') + lossy + keptTab + (foreignLine ? ' ' + foreignLine : '') : '';
        if (arrayNotice) setFileNotice(arrayNotice);
        else if (warning) {
          editableCopy.current = { notice: warning, tabId: savedTabId, formats: format === 'dwg' ? editableCopyFormats(targetDoc, serialized.notices) : [] };
          setFileNotice(warning);
        }
        else if (format === 'f2d' && !renameActiveTab && !targetTab.beditSession) {
          if (res.via === 'browser') await checkDownload(serialized.fileName, false);
          else setFileNotice(trBi("Copy saved · ", "Kopi gemt · ", uiLang) + (pickedBase || confirmedName));
        }
        else if (where && !associate) setFileNotice(where + (foreignLine ? ' ' + foreignLine : ''));
        else if (foreignLine && (confirmed || !associate)) setFileNotice(res.via === 'browser' ? foreignLine
          : trBi("Saved · ", "Gemt · ", uiLang) + confirmedName + '. ' + foreignLine);
        if (associate && confirmed) {
          let updatedTarget = false;
          const nextTabs = tabsRef.current.map((t) => {
            if (t.tabId !== savedTabId) return t;
            const next = applySaveAs(t, receipt, confirmedBase, res.via === 'browser' ? {} : { ...origin, choose: false });
            updatedTarget = next !== t;
            return next;
          });
          if (updatedTarget) {
            settledTarget = true;
            const saved = nextTabs.find(t => t.tabId === savedTabId)!;
            const resolved = renameNewDrawingsNamedLike(nextTabs, saved, uiLang).tabs;
            flushSync(() => setTabs(resolved));
            reconcileInstanceAutosaveForTabs(resolved);
          }
        }
        const sourceWasF2d = resolveDrawingFileFormat(targetTab.sourceFileName, defaultDrawingFormat) === 'f2d';
        const previousTabFileName = targetTab.sourceFileName ?? formatDrawingFileName(targetTab.doc.name, defaultDrawingFormat);
        const formatVersion =
          format === 'dwg'
            ? (copy2018 ? 'DWG 2018' : 'DWG R2000 (AC1015)')
            : format === 'dxf'
              ? `DXF ${inspectDxfExport(targetDoc, uiLang).version}`
              : format === 'f2d'
                ? 'Desk2D .f2d'
                : format === 'svg'
                  ? 'SVG 1.1'
                  : 'DWT';
        const detailLines = [
          ...[...serialized.notices, ...(serialized.info ?? [])].map(n => saveDetail(n, uiLang)),
          ...(warning ? [copyWarning(copy, uiLang, { log: true })] : []),
        ];
        const saveAsFb = buildSaveAsFeedback({
          fileName: confirmedName,
          format,
          version: formatVersion,
          sourceWasF2d,
          previousTabFileName,
          tabBoundToNewFile: settledTarget || (associate && res.via === 'browser' && !isClosingSaveAs),
          doc: targetDoc,
          detailLines,
          warn: Boolean(warning || arrayNotice),
          lang: uiLang,
        });
        // Plain Save As downloads only rebind after verification. Keep text, never the source drawing.
        if (associate && res.via === 'browser' && !confirmed) {
          const pending = pendingDownloads.current.get(savedTabId);
          if (!isClosingSaveAs && pending?.renameBase === confirmedBase) pending.saveAsFeedback = saveAsFb;
          appendLogs([`Download started for “${confirmedName}”.`]);
        } else {
          publishSaveAsFeedback(savedTabId, saveAsFb);
        }
        if (alsoF2d) saveF2dAfter(savedTabId);
        if ((format === 'dxf' || format === 'dwg' || format === 'svg') && !targetTab.beditSession) {
          noteNestSavedWhole(savedTabId, targetDoc, !arrayNotice && !warning);
        }
      } catch (err) {
        tooLargeFailure(err);
      }
        });
      } finally {
        if (saveAsInFlightSeqRef.current === openSeq) saveAsInFlightSeqRef.current = null;
        if (started && !isOwnDialogOpen()) settleSaveAsPrompt(openSeq, settledTarget);
      }
    },
    [runSave, publishSaveAsFeedback, confirmLinkedDxf, saveAsTabId, settleSaveAsPrompt, checkDownload, supersedeDownloads, downloadBlobWithUsage, reconcileInstanceAutosaveForTabs, appendLogs, uiLang, confirmArrayCopy, defaultDrawingFormat, askDwgLoss, askDxfLoss, saveF2dAfter, foreignDwgLine, noteNestSavedWhole, showSketchDimsForSave],
  );

  const handleSaveAll = useCallback(async (options?: {
    onlyDirty?: boolean; preserveRecovery?: boolean; folder?: boolean; closing?: boolean; except?: string;
  }): Promise<boolean> => runSave(async () => {
    const snapshots = tabsRef.current.filter(t => t.tabId !== options?.except);
    const sources = snapshots.map(t => ({
      tabId: t.tabId, doc: t.beditSession?.savedDoc ?? t.doc,
      sourceFileName: t.sourceFileName, dirty: Boolean(t.dirty || t.beditSession?.dirty),
      unchangedBytes: unchangedOpenedBytes(t),
    }));
    try {
      const artifacts = buildSaveAllArtifacts(sources, defaultDrawingFormat, { ...options, lang: uiLang });
      if (!artifacts.length) return false;
      const arrayNotice = artifacts.find(a => a.arrayNotice)?.arrayNotice;
      if (arrayNotice && !await confirmArrayCopy(arrayNotice)) return false;
      // The DWG files that lose something are named in one question before anything is written (dwg-moenster-advarsel-01).
      // A drawing without changes, or whose user already answered for it, is not asked about again.
      const dwgLoss = saveAllDwgLossFiles(artifacts, i => {
        const tab = snapshots[i];
        return Boolean(tab.dirty || tab.beditSession?.dirty) && !askedDwgLoss.current.has(tab.tabId);
      });
      let alsoF2d = false;
      if (dwgLoss.length) {
        const choice = await askDwgLossFiles(dwgLoss);
        if (choice === 'cancel') {
          setFileNotice(null);
          appendLogs(['SAVEALL cancelled.']);
          return false;
        }
        for (const f of dwgLoss) askedDwgLoss.current.add(snapshots[f.tabIndex].tabId);
        alsoF2d = choice === 'both';
      }
      // "Also add .f2d files": in the same folder or ZIP; a single drawing gets its .f2d saved after the DWG.
      const written = alsoF2d && (options?.folder || artifacts.length > 1)
        ? withSaveAllF2dCopies(artifacts, sources, new Set(dwgLoss.map(f => f.tabIndex))) : artifacts;
      const complete = artifacts.every(a => !a.notices.length && !snapshots[a.tabIndex].beditSession?.dirty);
      let confirmed = false;
      let partialVerify = false;
      const copies = artifacts.map(a => ({
        fileName: a.fileName, notices: a.notices, pendingBlock: !!snapshots[a.tabIndex].beditSession?.dirty,
      }));
      let destination: string;
      let zip = false;
      let singleBind: { tab: DocTabState; origin: SaveOrigin; fileName: string; via: 'tauri' | 'browser' | 'picker' } | null = null;
      if (options?.folder && supportsSaveToDirectoryPicker()) {
        const picker = (window as unknown as {
          showDirectoryPicker(opts: { mode: 'readwrite' }): Promise<BrowserDirectoryHandle>;
        });
        const dir = await picker.showDirectoryPicker({ mode: 'readwrite' }).catch((error: unknown) => {
          if ((error as Error)?.name !== 'AbortError') throw error;
          return null;
        });
        if (!dir) {
          progress('export_cancel');
          const message = trBi('Folder selection cancelled. Retry or use Save All to download instead.',
            'Mappevalg afbrudt. Prøv igen, eller hent filerne med Gem alle.', uiLang);
          setFileNotice(message);
          appendLogs([message]);
          return false;
        }
        await writeArtifactsToDirectory(dir, written);
        supersedeDownloads(artifacts.map(a => snapshots[a.tabIndex].tabId));
        destination = dir.name ?? 'folder';
        confirmed = true;
        for (const a of written) recordUsageFileExport(a.fileName);
      } else {
        zip = artifacts.length > 1;
        const output = artifacts.length === 1 ? artifacts[0] : buildSaveAllZip(written);
        const singleTab = artifacts.length === 1 ? snapshots[artifacts[0].tabIndex] : undefined;
        // A single unbound new/template drawing saved via SAVEALL picks and binds its own destination so the next
        // Ctrl+S saves straight into the same file (and never touches a template file).
        const bindSingle = Boolean(
          singleTab && !options?.preserveRecovery && complete && !arrayNotice &&
          !singleTab.saveOrigin?.destination && !singleTab.saveOrigin?.protectExisting,
        );
        const origin: SaveOrigin | undefined = singleTab
          ? (bindSingle
            ? { ...singleTab.saveOrigin, copy: false, choose: true }
            : { ...singleTab.saveOrigin, copy: true })
          : undefined;
        if (origin && arrayNotice) origin.protectExisting = true;
        const blob = new Blob([output.bytes as unknown as BlobPart], { type: output.mimeType });
        const result = bindSingle
          ? await downloadBlobFile(blob, output.fileName, { origin, direct: true, renewActivation })
          : await downloadBlob(blob, output.fileName, origin);
        if (result.cancelled) { progress('export_cancel'); setFileNotice(interruptedSave(uiLang, !getTauriInvoke())); appendLogs(['SAVEALL cancelled.']); return false; }
        if (!result.saved) throw new Error(result.error ?? 'Could not write file.');
        supersedeDownloads(artifacts.map(a => snapshots[a.tabIndex].tabId));
        recordUsageFileExport(output.fileName);
        if (alsoF2d && artifacts.length === 1) saveF2dAfter(snapshots[artifacts[0].tabIndex].tabId);
        const pickedBase = result.path ? basenameFromPath(result.path) : '';
        const singleFormat = singleTab ? resolveDrawingFileFormat(output.fileName, defaultDrawingFormat) : null;
        const singleConfirmedName =
          bindSingle && singleFormat && pickedBase && hasDrawingExtension(pickedBase) &&
          resolveDrawingFileFormat(pickedBase, singleFormat) === singleFormat
            ? pickedBase
            : output.fileName;
        if (bindSingle && singleTab && origin) {
          singleBind = { tab: singleTab, origin, fileName: singleConfirmedName, via: result.via };
        }
        destination = pickedBase || output.fileName;
        // Drawings copied in full can be confirmed after a plain download; converted ones stay marked.
        const verifiable = artifacts.filter(a => !a.notices.length && !snapshots[a.tabIndex].beditSession?.dirty);
        const verify = (list: typeof artifacts, notice?: string): DownloadToVerify | undefined => options?.preserveRecovery ? undefined : {
          saves: list.map(a => {
            const snapshot = snapshots[a.tabIndex];
            const fileName = singleBind && snapshot === singleBind.tab ? singleBind.fileName : (snapshot.sourceFileName ?? a.fileName);
            return { snapshot, fileName, confirmed: true, lossless: true };
          }),
          docs: list.map(a => [snapshots[a.tabIndex].tabId, sources[a.tabIndex].doc]),
          notice,
        };
        confirmed = result.via !== 'browser' ||
          (complete && await checkDownload(destination, Boolean(options?.closing), verify(artifacts)));
        if (result.via === 'browser' && !complete && !options?.closing && !arrayNotice && verifiable.length && !options?.preserveRecovery) {
          partialVerify = true;
          // The question replaces the copy warning in the notice, so it carries the warning too (dwg-farvebesked-b1).
          void checkDownload(destination, false, verify(verifiable, (uiLang === 'da'
            ? 'Er “' + destination + '” hentet? Bekræft fjerner * undtagen på konverterede tegninger.'
            : 'Did “' + destination + '” download? Confirming clears * except on converted drawings.')
            + ' ' + copyWarning(copies, uiLang, { zip })));
        }
      }
      notifyDesktopNudgeSaveOrExport();
      progress(confirmed?'export_ok':'download_start');
      if(confirmed && complete && artifacts.some(a=>snapshots[a.tabIndex].dirty&&!snapshots[a.tabIndex].example)) progress('result');
      const warning = complete ? '' : copyWarning(copies, uiLang, { zip, closing: options?.closing });
      // The message names the files (skabelon-indgange-01), and which of them were copied unchanged.
      const unchangedNames = artifacts.filter(a => a.unchanged).map(a => a.fileName);
      appendLogs(['SAVEALL: ' + (confirmed ? 'Saved ' : 'Download started for ') + destination,
        ...(zip || options?.folder ? [`SAVEALL: Files: ${written.map(a => a.fileName).join(', ')}.`] : []),
        ...(unchangedNames.length ? [`SAVEALL: Unchanged, copied as opened: ${unchangedNames.join(', ')}.`] : []),
        ...artifacts.flatMap(a => [...a.notices, ...(a.info ?? [])].map(n => a.fileName + ' · ' + saveDetail(n, uiLang))),
        ...(warning ? [copyWarning(copies, uiLang, { zip, closing: options?.closing, log: true })] : []),
        // Save All keeps every drawing whole; a DXF/DWG of a nested drawing says that it holds the originals too.
        ...artifacts.filter(a => /\.(dxf|dwg)$/i.test(a.fileName) && inspectNestExport(sources[a.tabIndex].doc).doubled)
          .map(a => a.fileName + ' · ' + nestExportWarning(uiLang))]);
      if (arrayNotice) setFileNotice(arrayNotice);
      else if (warning && !partialVerify) setFileNotice(warning);
      if (options?.preserveRecovery) return confirmed && complete;
      // Archives and folder exports are copies. Never rebind tabs to deduplicated archive member names.
      const settled = settleDrawingSaves(artifacts.map(a => {
        const snapshot = snapshots[a.tabIndex];
        const fileName = singleBind && snapshot === singleBind.tab ? singleBind.fileName : (snapshot.sourceFileName ?? a.fileName);
        return { snapshot, fileName, confirmed, lossless: !a.notices.length };
      }));
      if (singleBind && singleBind.via !== 'browser') {
        const live = tabsRef.current.find(t => t.tabId === singleBind!.tab.tabId);
        refreshSaveBinding(singleBind.tab, live, singleBind.origin, settled, true, singleBind.fileName);
      }
      return complete && settled;
    } catch (err) {
      progressExport({saved:false,cancelled:(err as Error).name==='AbortError',via:''},'other',false);
      const message = (err as Error).name === 'AbortError' ? (trBi("SAVEALL cancelled.", "Gem alle annulleret.", uiLang))
        : saveAllError(err, uiLang, { folder: supportsSaveToDirectoryPicker() });
      setFileNotice(message);
      appendLogs([message]);
      return false;
    }
  }), [runSave, defaultDrawingFormat, appendLogs, uiLang, checkDownload, supersedeDownloads, settleDrawingSaves, confirmArrayCopy, askDwgLossFiles, saveF2dAfter, renewActivation]);
  handleSaveAllRef.current = handleSaveAll;

  const handleSaveAllToFolder = useCallback(() => handleSaveAll({ folder: true }), [handleSaveAll]);

  const handleOpenBatchExport = useCallback(
    (initialFormat: BatchExportFormat) => {
      setBatchExportInitialFormat(initialFormat);
      openModal('batchExport');
    },
    [openModal],
  );

  const handleBatchExport = useCallback(
    async (
      sources: BatchSource[],
      format: BatchExportFormat,
      pdfConfig: BatchPdfConfig,
      archiveBaseName: string,
    ) => {
      if (!batchSelectionIsCurrent(sources, tabsRef.current)) return false;
      // bank-f-054 rest: each nested drawing gets the Export DXF question (never for .f2d, which only keeps the nest).
      const selected = sources;
      let nestAnswers: NestBatchAnswer<BatchSource>[] = [];
      if (format !== 'f2d-zip') {
        const resolved = await resolveNestBatchSources(
          selected,
          (s, info) => chooseNestExport(s.tabId, info, selected.length > 1 ? s.sourceFileName ?? s.doc.name : undefined),
          { forPlot: format === 'pdf-merged' || format === 'pdf-zip' },
        );
        if (!resolved) return true;
        if (!batchSelectionIsCurrent(selected, tabsRef.current)) return false;
        // A sheet file never carries an out-of-date kerf toolpath (PDF has none): nothing is written then.
        const staleSheets = format === 'pdf-merged' || format === 'pdf-zip'
          ? undefined
          : resolved.answers.find((a) => a.choice === 'sheets' && nestSheetsStaleKerf(a.source.doc).length > 0);
        if (staleSheets && blockStaleSheetKerf(staleSheets.source.tabId, staleSheets.source.doc,
          selected.length > 1 ? staleSheets.source.sourceFileName ?? staleSheets.source.doc.name : undefined)) {
          setDialog(null);
          return true;
        }
        if (format === 'dxf-zip' || format === 'dwg-zip' || format === 'svg-zip') {
          const sheets = new Set(resolved.answers.filter(a => a.choice === 'sheets').map(a => a.source.tabId));
          for (const [i, source] of resolved.sources.entries()) {
            if (!sheets.has(source.tabId)) continue;
            const doc = checkedSheetFile(source.doc, format === 'dxf-zip' || format === 'dwg-zip');
            if (!doc) { setDialog(null); return true; }
            resolved.sources[i] = { ...source, doc };
          }
        }
        sources = resolved.sources;
        nestAnswers = resolved.answers;
      }
      let dxfArrayAsked = false;
      if (format === 'dxf-zip') {
        for (const { doc } of sources) {
          const { arrayNotice } = inspectDxfExport(doc, uiLang);
          if (!arrayNotice) continue;
          // Declining the static-copy warning is the user's choice, not a failed export. It also names what the DXF
          // files lose (dxf-xref-tab-02), so the user gets one question.
          const files = sources.map(({ doc: d }) => ({ fileName: formatDrawingFileName(d.name, 'dxf'), losses: dxfLosses(d) }));
          if (!await confirmArrayCopy(withDxfLossText(arrayNotice, dxfLossQuestionFiles(files, uiLang)))) return true;
          if (!batchSelectionIsCurrent(selected, tabsRef.current)) return false;
          dxfArrayAsked = true;
          break;
        }
      }
      try {
        let result =
          format === 'pdf-merged'
            ? buildBatchPdfExport(sources, 'merged', { ...pdfConfig, archiveBaseName, lang: uiLang })
            : format === 'pdf-zip'
              ? buildBatchPdfExport(sources, 'zip', { ...pdfConfig, archiveBaseName, lang: uiLang })
              : buildBatchFormatZip(
                  sources,
                  format.replace('-zip', '') as 'dwg' | 'dxf' | 'f2d' | 'svg',
                  archiveBaseName,
                  uiLang,
                );
        // What the DWG files lose is said before the archive is saved, with the choice to add the .f2d files.
        if (format === 'dwg-zip') {
          const choice = await askDwgLossFiles(result.files ?? []);
          if (choice === 'cancel') {
            appendLogs([`Save cancelled ("${result.fileName}").`]);
            return true;
          }
          if (!batchSelectionIsCurrent(selected, tabsRef.current)) return false;
          if (choice === 'both') result = buildBatchFormatZip(sources, 'dwg', archiveBaseName, uiLang, { alsoF2d: true });
        }
        // The same for DXF (dxf-xref-tab-01), unless the array question was just asked: one question, never two.
        if (format === 'dxf-zip' && !dxfArrayAsked) {
          const choice = await askDxfLossFiles((result.files ?? []).map((f, i) => ({ fileName: f.fileName, losses: dxfLosses(sources[i].doc) })));
          if (choice === 'cancel') {
            appendLogs([`Save cancelled ("${result.fileName}").`]);
            return true;
          }
          if (!batchSelectionIsCurrent(selected, tabsRef.current)) return false;
          if (choice === 'both') result = buildBatchFormatZip(sources, 'dxf', archiveBaseName, uiLang, { alsoF2d: true });
        }
        void downloadBlobWithUsage(
          new Blob([result.bytes as unknown as BlobPart], { type: result.mimeType }),
          result.fileName,
          result.fileName,
          'batchExport',
        ).then((res) => {
          // A merged PDF is reported by downloadBlobWithUsage; a PDF ZIP is still a PDF export.
          if (format === 'pdf-zip' && !res.cancelled) notePdfExportOutcome(res.saved ? 'ok' : 'failed');
        });
        setDialog(null);
        const unitLabel = format === 'pdf-merged' || format === 'pdf-zip'
          ? (result.count === 1 ? 'sheet' : 'sheets') : (result.count === 1 ? 'drawing' : 'drawings');
        const batchExt = format.startsWith('pdf') ? 'pdf' : format.replace('-zip', '');
        appendLogs([
          `${format.startsWith('pdf') ? 'EXPORTALLPDF' : 'BATCHEXPORT'}: Exported ${result.count} ${unitLabel} to "${result.fileName}" (${result.bytes.length} bytes).`,
          ...result.notices.slice(0, 3).map((n) => `${trBi('Batch export notice', 'Bemærkning ved batch-eksport', uiLang)}: ${batchNotice(n.replace(/\.+$/, ''), uiLang)}.`),
          ...nestAnswers.filter((a) => a.choice === 'sheets')
            .map((a) => nestSheetsExportedLog(`${sanitizeDrawingBaseName(a.source.doc.name + '_sheets')}.${batchExt}`, a.info, uiLang)),
          ...nestAnswers.filter((a) => a.choice === 'whole' && a.info.doubled)
            .map((a) => `${a.source.sourceFileName ?? a.source.doc.name} · ${nestExportWarning(uiLang)}`),
        ]);
        return true;
      } catch (err) {
        appendLogs([`Batch export error: ${(err as Error).message}`]);
        if (format.startsWith('pdf')) notePdfExportOutcome('failed');
        return false;
      }
    },
    [appendLogs, confirmArrayCopy, uiLang, downloadBlobWithUsage, chooseNestExport, askDwgLossFiles, askDxfLossFiles, blockStaleSheetKerf, checkedSheetFile],
  );

  const handleOpenRenameDrawing = useCallback(
    (tabIdx?: number) => {
      const target = tabsRef.current[typeof tabIdx === 'number' ? tabIdx : safeIdx];
      if (!target) return;
      setRenameTabId(target.tabId);
      openModal('renameDrawing');
    },
    [safeIdx, liveTabIdsKey, openModal],
  );

  const handleRenameDrawingConfirm = useCallback(
    (nextBaseName: string) => {
      const cleanName = sanitizeDrawingBaseName(nextBaseName, 'Drawing1');
      // Only the tab the dialog was opened for: never the tab that happens to be active, never a position.
      const targetTab = renameTabId ? tabsRef.current.find((t) => t.tabId === renameTabId) : undefined;
      if (!targetTab) {
        setDialog(null);
        setRenameTabId(null);
        return;
      }
      const tabFmt = resolveDrawingFileFormat(targetTab.sourceFileName, defaultDrawingFormat);
      const nextFileName = formatDrawingFileName(cleanName, tabFmt);
      setTabs((prev) =>
        prev.map((t) => {
          if (t.tabId !== targetTab.tabId) return t;
          return {
            ...t,
            doc: { ...t.doc, name: cleanName, modifiedAt: new Date().toISOString() },
            beditSession: t.beditSession
              ? { ...t.beditSession, savedDoc: { ...t.beditSession.savedDoc, name: cleanName } }
              : t.beditSession,
            sourceFileName: nextFileName,
            userNamed: true,
            dirty: true,
            // A rename is an edit: a save running meanwhile must not mark it saved, and autosave picks it up.
            editRevision: t.editRevision + 1,
          };
        }),
      );
      appendLogs([`RENAMEDWG: Renamed drawing to "${nextFileName}".`]);
      setDialog(null);
      setRenameTabId(null);
    },
    [renameTabId, defaultDrawingFormat, appendLogs],
  );

  const handleDuplicateTab = useCallback(
    (tabIdx?: number) => {
      const targetIdx =
        typeof tabIdx === 'number' && tabIdx >= 0 && tabIdx < tabsRef.current.length ? tabIdx : safeIdx;
      const sourceTab = tabsRef.current[targetIdx];
      if (!sourceTab) return;
      const sourceDoc = sourceTab.beditSession ? sourceTab.beditSession.savedDoc : sourceTab.doc;
      const tabFmt = resolveDrawingFileFormat(sourceTab.sourceFileName, defaultDrawingFormat);
      const clonedDoc = cloneDocumentForDuplicateTab(
        sourceDoc,
        tabsRef.current.map((t) => t.doc.name),
        uiLang === 'da' ? 'Kopi' : 'Copy',
      );
      const nextFileName = formatDrawingFileName(clonedDoc.name, tabFmt);
      const newTab = { ...makeFreshTab(clonedDoc, nextFileName), dirty: true };
      const insertAt = targetIdx + 1;
      setTabs((prev) => {
        const next = [...prev.slice(0, insertAt), newTab, ...prev.slice(insertAt)];
        return next;
      });
      setActiveTabIdx(insertAt);
      clearAllCommands();
      const pendingBlock = sourceTab.beditSession?.blockName;
      appendLogs([
        `DUPLICATETAB: Duplicated "${sourceTab.doc.name}" to "${nextFileName}".`,
        // The copy is made from the drawing as it was before BEDIT: say so instead of dropping the block edit silently.
        ...(pendingBlock ? [`DUPLICATETAB: The copy excludes the unsaved edit of block "${pendingBlock}". Save the block (BSAVE), then duplicate again.`] : []),
      ]);
      if (pendingBlock) setFileNotice(duplicatePendingBlockText(pendingBlock, uiLang));
    },
    [safeIdx, liveTabIdsKey, defaultDrawingFormat, clearAllCommands, appendLogs, uiLang],
  );

  const [ordinaryNotice, setFileNotice] = useState<string | null>(null);
  // Keep the earlier receipt for Cancel, but never offer it behind a new Save As.
  const download = ordinaryNotice || dialog === 'saveAs' ? undefined : pendingDownloads.current.get(currentTab.tabId);
  const fileNotice = ordinaryNotice ?? download?.notice ?? null;
  // Files can finish in either order. Once the card covers the ZIP, retire only its standalone
  // notice, before paint. Closing the card must not reveal it again or dismiss another message.
  useLayoutEffect(() => {
    if (fileCardShown && ordinaryNotice && refusedFiles.some(f => f.noDrawingsNotice === ordinaryNotice)) {
      setFileNotice(current => current === ordinaryNotice ? null : current);
    }
  }, [fileCardShown, ordinaryNotice, refusedFiles]);
  // Retire only the warning for this layer. Its history entry stays available after visibility is restored.
  useEffect(() => {
    const shown = hiddenLayerNotice.current;
    if (!shown || fileNotice !== shown.notice) return;
    if (shown.tabId === currentTab.tabId && sameTableName(shown.layer, doc.currentLayer) &&
        doc.layers.some((l) => sameTableName(l.name, shown.layer) && (!l.visible || l.frozen))) return;
    hiddenLayerNotice.current = null;
    setFileNotice(null);
  }, [fileNotice, currentTab.tabId, doc.currentLayer, doc.layers]);
  const unitStyleNoticeRef = useRef<{ notice: string; tabId: string; from: CadUnit; units: CadUnit } | null>(null);
  useEffect(() => {
    const shown = unitStyleNoticeRef.current;
    if (shown && fileNotice === shown.notice &&
        (shown.tabId !== currentTab.tabId || shown.units !== currentTab.doc.settings.units)) {
      unitStyleNoticeRef.current = null;
      setFileNotice(null);
    }
  }, [fileNotice, currentTab.tabId, currentTab.doc.settings.units]);
  useEffect(() => {
    if (!editNotice) return;
    setFileNotice(editNotice);
    setEditNotice(null);
  }, [editNotice]);
  // The download can finish asynchronously. Do not apply a stale sheet to a different drawing or revision.
  useEffect(() => {
    if (!pdfSheetUpdate) return;
    const stale = currentTab.tabId !== pdfSheetUpdate.tabId || !doc.layouts.includes(pdfSheetUpdate.before) || dialog === 'plot';
    if (!pdfSheetUpdate.shown) {
      if (stale) setPdfSheetUpdate(null);
    } else if (fileNotice !== pdfSheetUpdate.notice) setPdfSheetUpdate(null);
    else if (stale) {
      setFileNotice(null);
      setPdfSheetUpdate(null);
    }
  }, [fileNotice, pdfSheetUpdate, doc.layouts, currentTab.tabId, dialog]);
  const fileNoticeRef = useRef<HTMLDivElement>(null);
  // "Layer X created" from the Layer Manager keeps the current layer and offers Make current (nyt-lag-aktuelt-01).
  // The notice goes when the layer becomes current another way or Undo removes it, so the button never does nothing.
  const newLayerNotice = useRef<{ notice: string; tabId: string; layer: string } | null>(null);
  useEffect(() => {
    const shown = newLayerNotice.current;
    if (!shown || fileNotice !== shown.notice) return;
    const tab = tabs.find((t) => t.tabId === shown.tabId);
    if (!tab || !tab.doc.layers.some((l) => l.name === shown.layer) || tab.doc.currentLayer === shown.layer) {
      newLayerNotice.current = null;
      setFileNotice(null);
    }
  }, [fileNotice, tabs]);
  // The "Nesting done" notice and its "Export sheets only" button go when Undo (or an edit) removes the packed parts,
  // so the button never does nothing (nest-eksport-rest User Test R1 B6).
  useEffect(() => {
    const shown = nestSheetsNotice.current;
    if (!shown || fileNotice !== shown.notice) return;
    const tab = tabs.find((t) => t.tabId === shown.tabId);
    if (tab && !hasNestedParts(tab.doc)) {
      nestSheetsNotice.current = null;
      setFileNotice(null);
    }
  }, [fileNotice, tabs]);
  // Said when a new open closes the file card. It is about the card, not a tab, so the new tab does not clear it.
  const closedCardNotice = useRef<string | null>(null);
  startNewOpenRef.current = () => {
    if (refusedFiles.length) setRefusedFiles([]);
    const names = openProblemsRef.current;
    if (names.length === 0) return;
    openProblemsRef.current = [];
    setOpenBatch(n => n + 1); // a new card, not the old one rewritten (it takes the focus again, R2 N-02)
    setDrawingFailures([]);
    const said = closedOpenNoticeText(names, uiLang);
    appendLogs([said]);
    closedCardNotice.current = said;
    setFileNotice(said);
  };
  // A dialog belongs to the drawing it was opened on. A drawing dropped on the window, opened from Explorer or still
  // loading when the dialog opened gets a tab and becomes active behind the dialog. The dialog's own drawing is made
  // active again, so the dialog keeps working on it with everything typed into it, and the other drawing stays open
  // in its own tab. Only when the dialog's drawing was closed meanwhile does the dialog close (gns-gem-gendan-01).
  // Dialogs that keep their own tab, concern no drawing or follow the active drawing stay as they are.
  const dialogOwnerRef = useRef<DialogOwner | null>(null);
  useEffect(() => {
    const check = dialogTabCheck(dialogOwnerRef.current, dialog, currentTab.tabId);
    if (!dialog) dialogOwnerRef.current = null;
    else if (check === 'bind') dialogOwnerRef.current = { dialog, tabId: currentTab.tabId };
    else if (check === 'return') {
      const ownerIdx = tabs.findIndex((t) => t.tabId === dialogOwnerRef.current?.tabId);
      const tabName = (t: DocTabState) => t.sourceFileName ?? formatDrawingFileName(t.doc.name, defaultDrawingFormat);
      let notice: string;
      if (ownerIdx >= 0) {
        notice = trFmt('"{v0}" opened in its own tab. The open window still works on "{v1}".',
          { v0: tabName(currentTab), v1: tabName(tabs[ownerIdx]) }, uiLang);
        setActiveTabIdx(ownerIdx);
      } else {
        dialogOwnerRef.current = null;
        setDialog(null);
        setDialogTab(undefined);
        notice = trBi("Another drawing became active, so the open window was closed. Nothing was changed.",
          "En anden tegning blev aktiv, så det åbne vindue blev lukket. Intet er ændret.", uiLang);
      }
      setFileNotice(notice);
      appendPassiveLogs([notice]);
    }
  }, [dialog, currentTab, tabs, defaultDrawingFormat, uiLang, appendPassiveLogs]);
  // The same file opened again (ny-fane-navne-dubletfil-01): the switch notice offers a second copy of this file.
  const duplicateOpenRef = useRef<{ notice: string; tabId: string; file: File; origin?: SaveOrigin } | null>(null);
  /**
   * Place an opened file's tab. When a tab with the same name is already open but the file could not be shown
   * to be the same (other bytes, or no fingerprint), the file still gets its own tab and the notice says why.
   */
  const renamedNewTold = useRef(new Set<string>());
  const placeImportedTab = useCallback((prev: DocTabState[], tab: DocTabState) => {
    const placed = renameNewDrawingsNamedLike(importTabs(prev, tab), tab, uiLang);
    const next = placed.tabs;
    for (const [from, to] of placed.renamed) {
      // Said once in the history, also when React runs this update twice.
      if (renamedNewTold.current.has(`${tab.tabId}|${to}`)) continue;
      renamedNewTold.current.add(`${tab.tabId}|${to}`);
      appendLogs([formatUi(tUi('openDuplicate.renamedNew', uiLang), { from, to, file: tab.sourceFileName ?? '' })]);
    }
    const duplicate = tab.sourceFileName ? findOpenDuplicate(next.filter((t) => t !== tab), tab.sourceFileName, tab.openedContentHash ?? null) : null;
    if (duplicate && duplicate.kind !== 'same') {
      const labels = drawingTabLabels(next.map(t => ({
        displayFileName: t.sourceFileName ?? formatDrawingFileName(t.doc.name, defaultDrawingFormat),
      })));
      setFileNotice(formatUi(tUi(duplicate.kind === 'differs' ? 'openDuplicate.differs' : 'openDuplicate.unknown', uiLang),
        { file: tab.sourceFileName ?? '', tab: labels[next.indexOf(tab)] }));
    }
    return next;
  }, [importTabs, uiLang, appendLogs, defaultDrawingFormat]);
  const updatedNotice = trFmt("Desk2D updated to v{v0}.", { v0: appUpdate.currentVersion }, uiLang);
  const submittedNotice = trBi("If Desk2D does not restart after installation, open it from Start.", "Hvis Desk2D ikke genstarter efter installationen, så åbn appen fra Start.", uiLang);
  const unchangedNotice = trBi("The same version is still running. Check the update in Microsoft Store.", "Samme version kører stadig. Tjek opdateringen i Microsoft Store.", uiLang);
  useEffect(() => {
    if (appUpdate.storeReceipt === 'verified') {
      setFileNotice(updatedNotice);
    } else if (appUpdate.storeReceipt === 'submitted') {
      setFileNotice(submittedNotice);
    } else if (appUpdate.storeReceipt === 'unchanged') {
      setFileNotice(unchangedNotice);
    }
  }, [appUpdate.storeReceipt, updatedNotice, submittedNotice, unchangedNotice]);
  /** Large-file import progress (DXF streams in slices so the UI stays responsive and can cancel). */
  /**
   * Large-file import banner. It belongs to one import (`id`) and its Cancel aborts that import's own
   * `controller`: imports can overlap, and one finishing must not take another one's banner or Cancel away.
   */
  const [importProgress, setImportProgress] = useState<DrawingImport | null>(null);
  const { checkDxf, dxfDialog } = useDxfOpenDialog(uiLang === 'da');
  const { askFill, fillDialog } = useFillPrompt(false);
  const { askSvgSize, svgDialog } = useSvgImportDialog();
  const { askPdfImport, pdfDialog } = usePdfImportDialog();
  /** The notice after PDFIMPORT, PDFATTACH and IMAGEATTACH, with its Calibrate Scale button (pdf-import-side-01). */
  const calibrateNoticeRef = useRef<{ notice: string; tabId: string; ids: string[] | null } | null>(null);
  // Undo or erasing an attachment also removes its calibration action.
  useEffect(() => {
    const shown = calibrateNoticeRef.current;
    const ids = shown?.ids;
    if (ids && fileNotice === shown.notice && shown.tabId === currentTab.tabId &&
        !doc.entities.some((e) => ids.includes(e.id))) {
      calibrateNoticeRef.current = null;
      setFileNotice(null);
    }
  }, [doc.entities, fileNotice, currentTab.tabId]);
  const largeDxfQueue = useRef(Promise.resolve());
  // A second large import can still parse and be cancelled while the first builds its display index.
  const scenePreparation = useRef(Promise.resolve());
  const importProgressRef = useRef(importProgress);
  importProgressRef.current = importProgress;
  const showingWelcome = welcome && !dialog && (welcome.manual || (startupReady && !activeCommand &&
    tabs.length === 1 && currentTab.tabId === initialTabId && !currentTab.dirty));
  const pauseUpdateNotice = fileNotice === updatedNotice && (!startupReady || showingWelcome || !!dialog);
  // gendan-besked-01: unsaved work goes first on the start card, or on a card of its own when that is not shown.
  const recoveryInWelcome = Boolean(showingWelcome && welcome && !welcome.manual && hasAutosave && recoveryView !== 'closed');
  const recoveryCardShown = hasAutosave && !dialog && !recoveryInWelcome && !(showingWelcome && welcome?.manual) &&
    (recoveryView === 'open' || (recoveryView === 'auto' && startupReady && !showingWelcome && !activeCommand && isUntouchedStartTab(tabs, initialTabId)));
  const laterRecovery = useCallback(() => {
    setRecoveryStatus(null);
    const waiting = hasAutosaveRef.current;
    setRecoveryView((v) => (v === 'auto' && !waiting ? v : 'closed'));
  }, []);
  useEffect(() => {
    if (!hasAutosave && recoveryView === 'open') setRecoveryView('closed');
  }, [hasAutosave, recoveryView]);
  const recoveryPanel = () => (
    <RecoveryPanel rows={recoveryRowsList} lang={uiLang} busy={recoveryBusy} status={recoveryStatus}
      onRestoreAll={() => void restoreRecoveryRows(recoveryRowsList)}
      onRestore={(row) => void restoreRecoveryRows([row as RecoveryRow<AnyRecoverableAutosave>])}
      onDiscard={(row) => void discardRecoveryRow(row as RecoveryRow<AnyRecoverableAutosave>)} />
  );

  // Messages from Desk2D to selected app versions. They arrive with the update check (see appMessages.ts).
  const [appMessages, setAppMessages] = useState<AppMessage[]>([]);
  const [dismissedAppMessages, setDismissedAppMessages] = useState(() => readDismissedAppMessages());
  const [hiddenAppMessages, setHiddenAppMessages] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => subscribeAppMessagesFeed((feed) => setAppMessages(parseAppMessages(feed))), []);
  useEffect(() => {
    // "Don't show again" in another browser tab applies here too.
    const onStorage = (e: StorageEvent) => {
      if (e.key === null || e.key === APP_MESSAGES_DISMISSED_STORAGE_KEY) setDismissedAppMessages(readDismissedAppMessages());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);
  // The expiry date belongs to the viewer. An open drawing may span midnight or a suspended tab.
  const [messageDay, setMessageDay] = useState(() => localDateString(new Date()));
  useEffect(() => {
    if (!appMessages.length) return;
    let timer: number;
    const refresh = () => {
      window.clearTimeout(timer);
      const now = new Date();
      setMessageDay(localDateString(now));
      const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
      timer = window.setTimeout(refresh, midnight.getTime() - now.getTime());
    };
    refresh();
    window.addEventListener('pageshow', refresh);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pageshow', refresh);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [appMessages.length]);
  const appMessage = useMemo(
    () => selectAppMessage(appMessages, {
      currentVersion: appUpdate.currentVersion,
      channel: resolveAppMessageChannel(appUpdate.runtime, appUpdate.bundleKind),
      now: new Date(),
      dismissed: dismissedAppMessages,
      hidden: hiddenAppMessages,
    }),
    [appMessages, messageDay, appUpdate.currentVersion, appUpdate.runtime, appUpdate.bundleKind, dismissedAppMessages, hiddenAppMessages],
  );
  // Never apply an event from a replaced button to a later download, even for an identical filename.
  const verifyingDownload = !!download;
  const answerDownload = (verified: boolean) => {
    const owner = currentTab.tabId;
    if (!download || activeTabIdRef.current !== owner || pendingDownloads.current.get(owner) !== download) return;
    pendingDownloads.current.delete(owner);
    refreshDownloads();
    if (verified) confirmDownload(download);
  };
  const verifyButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!verifyingDownload) return;
    if (downloadQuestion || confirmRequest) return;
    // Enter belongs to the button only while it has focus. Never intercept a command or text being typed.
    const focused = document.activeElement;
    if (!dialog && !activeCommandRef.current && (focused === document.body || focused?.closest('.cad-header, .cad-ribbon') ||
        (focused === cliInputRef.current && !cliInputRef.current?.value))) {
      verifyButton.current?.focus({ preventScroll: true });
    }
  }, [verifyingDownload, download, dialog, downloadQuestion, confirmRequest]);
  const floatingQueueBusy = verifyingDownload || !!errorReportOffer || !!importProgress || drawingFailures.length > 0 ||
    unsupportedOpens.length > 0 || recoveryCardShown || !!downloadQuestion || !!confirmRequest || !!commaQuestion;
  // The drawing, recovery and actionable notices take priority over a general message.
  const showAppMessage = startupReady && !cliHistoryExpanded && !showingWelcome && !dialog && !floatingQueueBusy &&
    !desktopNudgeVisible && !resultFeedbackVisible && appUpdate.mode !== 'off' && appUpdate.bundleKind !== 'msix';
  floatingQueueBusyRef.current = floatingQueueBusy;
  // A PDF's "different settings from the sheet" notice waits in the same line (toast-over-gembanner-01): it comes once
  // the save notice is answered and the notice line is free, never in place of the question.
  useEffect(() => {
    if (!pdfSheetUpdate || pdfSheetUpdate.shown || floatingQueueBusy || fileNotice !== null) return;
    setPdfSheetUpdate({ ...pdfSheetUpdate, shown: true });
    setFileNotice(pdfSheetUpdate.notice);
  }, [pdfSheetUpdate, floatingQueueBusy, fileNotice]);
  useEffect(() => {
    if (!desktopNudgeVisible) setDesktopNudgeShown(false);
    else if (!floatingQueueBusy && dialog === null) setDesktopNudgeShown(true);
  }, [desktopNudgeVisible, floatingQueueBusy, dialog]);
  useEffect(() => {
    for (const [owner, pending] of pendingDownloads.current) {
      if (!tabs.some(t => t.tabId === owner)) pendingDownloads.current.delete(owner);
      else if (pending.saves.length > 1) {
        for (const id of pending.docs.keys()) if (!tabs.some(t => t.tabId === id)) pending.docs.delete(id);
      }
    }
    const outdated = outdatedDownloadRef.current;
    if (outdated && fileNotice !== outdated.notice) outdatedDownloadRef.current = null;
    else if (outdated && !tabs.some(t => t.dirty && outdated.tabIds.includes(t.tabId))) {
      outdatedDownloadRef.current = null;
      setFileNotice(null);
    }
  }, [fileNotice, tabs]);
  useEffect(() => {
    // The one-click "Export sheets only" after NEST, the out-of-date kerf notice with its one-click fix, and
    // Calibrate Scale after a PDF import or an underlay (pdf-import-side-01) stay until OK, Esc, another notice
    // or a tab switch.
    if (fileNotice && fileNoticeRef.current && !checkingSave && !pauseUpdateNotice && !verifyingDownload &&
      fileNotice !== nestSheetsNotice.current?.notice && fileNotice !== nothingToPrintNotice.current &&
      fileNotice !== nestLeftOutNotice.current && fileNotice !== staleKerfNotice.current?.notice && fileNotice !== calibrateNoticeRef.current?.notice) {
      return clearNoticeAfter(fileNoticeRef.current, setFileNotice, 7000);
    }
  }, [fileNotice, pauseUpdateNotice, checkingSave, verifyingDownload]);
  // A notice about a drawing (such as a save warning naming its file) belongs to the tab that was active when it
  // appeared. Switching to another tab clears it, so it never sits over a different drawing. A notice set in the
  // same update as the switch (a new or duplicated tab) belongs to the new tab. Update notices are not about a tab.
  const noticeTab = useRef<string | null>(null);
  useEffect(() => {
    noticeTab.current = fileNotice ? currentTab.tabId : null;
  }, [fileNotice]); // eslint-disable-line react-hooks/exhaustive-deps -- record the tab only when the notice changes
  useEffect(() => {
    if (!fileNotice || checkingSave || [updatedNotice, submittedNotice, unchangedNotice, closedCardNotice.current].includes(fileNotice)) return;
    if (noticeTab.current !== null && noticeTab.current !== currentTab.tabId) setFileNotice(null);
  }, [currentTab.tabId]); // eslint-disable-line react-hooks/exhaustive-deps -- runs on a tab switch only

  const handleExportWBlock = useCallback((req?: WBlockRequest, nestSheets?: boolean, overrideDoc?: CadDocument): string | false | undefined | Promise<string | false> => {
    // A script (-WBLOCK) passes the drawing as it stood at that line; the dialog and the command line use the tab's.
    const srcDoc = isCadDoc(overrideDoc) ? overrideDoc : doc;
    try {
      // Command-line / legacy path without a request: a selected block insert, else the selection at 0,0, else the drawing.
      const selIns = srcDoc.entities.find((e) => selectedIds.has(e.id) && e.type === 'insert');
      const request: WBlockRequest =
        req ??
        (selIns && selIns.type === 'insert'
          ? { source: 'block', blockName: selIns.blockName }
          : selectedIds.size > 0
            ? { source: 'selection', entityIds: [...selectedIds], basePoint: { x: 0, y: 0 } }
            : { source: 'drawing' });
      // bank-f-054 rest: the whole drawing after NEST asks like Export DXF; Sheets only writes "<name>_sheets.dwg".
      if (request.source === 'drawing' && nestSheets === undefined && !currentTab.beditSession && inspectNestExport(srcDoc).ask) {
        void exportWithNestChoice('dwg', (sheets) => wblockRef.current?.(request, Boolean(sheets), overrideDoc) ?? false);
        return undefined;
      }
      const base = request.basePoint ?? { x: 0, y: 0 };
      // A block export never falls back to "the whole drawing": that would share far more than the user picked.
      if (request.source === 'block' && (!request.blockName || !Object.prototype.hasOwnProperty.call(srcDoc.blocks, request.blockName))) {
        const msg = `WBLOCK: Block "${request.blockName ?? ''}" has no definition in this drawing — nothing was saved.`;
        setFileNotice(msg);
        appendLogs([msg]);
        return;
      }
      let wdoc: CadDocument;
      let modelSpaceAttDefs: ReturnType<typeof getWBlockModelSpaceAttDefs> = [];
      if (request.source === 'block' && request.blockName) {
        wdoc = createWBlockDocument(srcDoc, { kind: 'block', blockName: request.blockName });
        modelSpaceAttDefs = getWBlockModelSpaceAttDefs(srcDoc, request.blockName);
      } else if (request.source === 'selection' && request.entityIds && request.entityIds.length > 0) {
        wdoc = createWBlockDocument(srcDoc, { kind: 'selection', entityIds: new Set(request.entityIds), basePoint: base, name: request.fileName || `${srcDoc.name}_part` });
      } else if (Math.abs(base.x) > 1e-9 || Math.abs(base.y) > 1e-9) {
        // Whole drawing moved to the picked base point: only Model Space is shifted — layers, styles, blocks
        // and layouts (paper space) stay exactly as in the drawing.
        // Layout viewports look at model coordinates, so their view centres move with the geometry.
        wdoc = {
          ...srcDoc,
          entities: srcDoc.entities.map((e) => translateEntity(e, -base.x, -base.y)),
          constraints: wblockRules(srcDoc, new Set(srcDoc.entities.map(e => e.id)), base).constraints,
          layouts: (srcDoc.layouts ?? []).map((l) =>
            l.viewports?.length
              ? { ...l, viewports: l.viewports.map((vp) => ({ ...vp, camera: { ...vp.camera, x: vp.camera.x - base.x, y: vp.camera.y - base.y } })) }
              : l,
          ),
        };
      } else {
        wdoc = srcDoc;
      }
      // Sheets only: the packed parts at their place on the sheets, nothing else (the drawing is not changed).
      const sheetsOnly = request.source === 'drawing' && nestSheets === true;
      if (sheetsOnly) wdoc = nestSheetsOnlyDoc(wdoc);
      const requestedName = request.fileName ? request.fileName.replace(/\.dwg$/i, '') + (sheetsOnly ? '_sheets' : '') : '';
      // Strip characters that are illegal in file names (e.g. an unnamed block "*U1").
      const fileBaseOf = (finalWdoc: CadDocument) =>
        (requestedName || finalWdoc.name || 'WBlock').replace(/\.dwg$/i, '').replace(/[<>:"/\\|?*]/g, '_').replace(/^_+/, '') || 'WBlock';
      const writeWBlock = async (finalWdoc: CadDocument): Promise<string | false> => {
        try {
          const fileBase = fileBaseOf(finalWdoc);
          // R2000 (AC1015): keeps the block definition with its fields + dynamic grips (Desk2D xdata), and loose field definitions.
          const { bytes, skipped, simplified, layoutViewports, blockMetaDropped, wblockRulesKept } =
            writeDwgR2000WithReport(finalWdoc, { modelSpaceAttDefs, wblock: request.source !== 'block' });
          // Ask for each file, even if a normal Save has already been confirmed for this tab.
          // A whole-drawing backup here could disclose objects outside the selection.
          if (request.source !== 'block' && srcDoc.constraints?.length) {
            const lost = wblockLossCount(srcDoc, finalWdoc, wblockRulesKept);
            const q = lost > 0 && dwgLossQuestion([parametricLossNote(lost, 0)], uiLang);
            if (q && !await new Promise<boolean>(resolve => setDownloadQuestion({
              title: q.title, message: q.message, confirmLabel: q.saveDwg, cancelLabel: q.cancel,
              defaultFocus: 'cancel', onConfirm: () => resolve(true), onCancel: () => resolve(false),
            }))) return false;
          }
          void downloadBlobWithUsage(
            new Blob([bytes as unknown as BlobPart], { type: 'application/octet-stream' }),
            `${fileBase}.dwg`,
            'dwg',
          );
          const fieldCount = modelSpaceAttDefs.length;
          const fieldNote = fieldCount > 0 ? `, ${fieldCount} ${fieldCount === 1 ? 'field' : 'fields'}` : '';
          // Count grips only when the writer actually stored them.
          const gripCount =
            request.source === 'block' && request.blockName && !blockMetaDropped.includes(request.blockName)
              ? (srcDoc.blocks[request.blockName]?.dynamicParams?.length ?? 0)
              : 0;
          const gripNote = gripCount > 0 ? `, ${gripCount} ${gripCount === 1 ? 'grip' : 'grips'}` : '';
          const simplifiedCount = Object.values(simplified).reduce((a, b) => a + b, 0);
          const lossNote =
            simplifiedCount + skipped > 0
              ? ` — ${simplifiedCount > 0 ? `${simplifiedCount} written as plain geometry (${Object.entries(simplified).map(([t, n]) => `${n} ${t}`).join(', ')})` : ''}${simplifiedCount > 0 && skipped > 0 ? ', ' : ''}${skipped > 0 ? `${skipped} skipped` : ''}`
              : '';
          const layoutNote = request.source === 'drawing' && (finalWdoc.layouts?.length ?? 0) > 0 ? `, ${finalWdoc.layouts.length} layout(s)` : '';
          // Layout viewports: exactly what the writer stored (kept for Desk2D / trimmed / dropped).
          const vpText = describeLayoutViewportReport(layoutViewports);
          const vpNote = vpText ? `; ${vpText.replace(/\.$/, '')}` : '';
          const metaText = describeBlockMetaDropped(blockMetaDropped);
          const metaNote = metaText ? `; ${metaText.replace(/\.$/, '')}` : '';
          const msg = `Saved "${fileBase}.dwg" (${finalWdoc.entities.length} objects${fieldNote}${gripNote}${layoutNote}, DWG R2000 format${lossNote}${vpNote}${metaNote}) to your Downloads folder.`;
          setFileNotice(msg);
          appendLogs([`WBLOCK: ${msg}`]);
          return `${fileBase}.dwg`;
        } catch (err) {
          setFileNotice(`WBLOCK failed: ${(err as Error).message}`);
          appendLogs([`WBLOCK error: ${(err as Error).message}`]);
          return false;
        }
      };
      return writeWBlock(wdoc);
    } catch (err) {
      setFileNotice(`WBLOCK failed: ${(err as Error).message}`);
      appendLogs([`WBLOCK error: ${(err as Error).message}`]);
      return false;
    }
  }, [doc, currentTab, selectedIds, appendLogs, exportWithNestChoice, uiLang, downloadBlobWithUsage]);
  const wblockRef = useRef(handleExportWBlock);
  wblockRef.current = handleExportWBlock;

  const handleOops = useCallback(() => {
    // Isolate BEDIT erase buffer from main Model Space erase buffer so OOPS never leaks block entities into Model!
    const buffer = (currentTab.beditSession ?? currentTab).lastErased;
    if (!buffer) {
      appendLogs([
        currentTab.beditSession
          ? 'OOPS: Nothing recently erased in this Block Editor session.'
          : 'OOPS: Nothing recently erased in this drawing to restore.',
      ]);
      return;
    }
    let log = '';
    commitDocChange(
      (d) => {
        const restored = restoreErased(d, buffer);
        log = restored.log;
        return restored.doc;
      },
      true,
      {
        undoLabel: 'Unerase (Oops)',
        onOutcome: (applied) => {
          if (!applied) return;
          mutateTab((tab) => (tab.beditSession ?? tab).lastErased === buffer ? withEraseBuffer(tab, null) : tab);
          appendLogs([log]);
        },
      },
    );
  }, [
    currentTab.beditSession,
    currentTab.lastErased,
    mutateTab,
    commitDocChange,
    appendLogs,
  ]);

  const handleEnterBedit = useCallback(
    (blockName: string, focusId?: string) => {
      if (doc.activeTraceId) {
        appendLogs(['TRACE mode active: exit Trace before editing block definitions (BEDIT).']);
        return;
      }
      if (currentTab.beditSession) {
        appendLogs(['BEDIT: Already editing a block in this tab. Save or Close it first.']);
        return;
      }
      const sess = enterBlockEditorSession(doc, blockName);
      if (!sess) return;
      const savedDoc = doc;
      const editingDoc: CadDocument = {
        ...doc,
        activeSpace: 'model',
        entities: sess.editingEntities,
        isoLinks: undefined,
        // Isolate block geometry from model-space parametric constraints (BSAVE persists block geometry separately)
        constraints: [],
        settings: { ...doc.settings, inferConstraints: false },
      };
      const canvas = canvasRef.current;
      const w = canvas ? canvas.clientWidth || 900 : 900;
      const h = canvas ? canvas.clientHeight || 600 : 600;
      // Keep the top label clear of both the editor and placement banners when opening a block.
      const topInset = Math.min(84, h / 4);
      editingDoc.camera = fitCameraForDoc(editingDoc, w, h - topInset);
      editingDoc.camera.y += topInset / (2 * editingDoc.camera.zoom);

      const focus = focusId && editingDoc.entities.some((e) => e.id === focusId) ? focusId : null;
      mutateTab((tab) => ({
        ...tab,
        doc: editingDoc,
        selectedIds: focus ? new Set([focus]) : new Set(),
        beditSession: {
          historyId: Symbol(),
          blockName,
          savedDoc,
          basePoint: sess.basePoint,
          fields: sess.fields,
          undoStack: [],
          redoStack: [],
          undoGroupStarts: [],
          undoMarks: [],
          undoControl: 'ALL',
          undoAuto: true,
          lastErased: null,
          dirty: false,
        },
      }));
      clearAllCommands();
      appendLogs([`BEDIT: Editing geometry of block "${blockName}" in isolated canvas (${describeBlockContents(doc.blocks[blockName])}). Type or click BSAVE when done.`]);
      if (focus) {
        // Opened by a double-click on a text of the block: that text is selected with its contents ready in Properties.
        setShowPropsPanel(true);
        setPropsEditFocus({ id: focus, edit: { kind: 'field', field: 'content' }, nonce: Date.now() });
      }
    },
    [currentTab.beditSession, doc, mutateTab, clearAllCommands, appendLogs],
  );

  const handleSaveBedit = useCallback(() => {
    const sess = currentTab.beditSession;
    if (!sess) {
      appendLogs(['BSAVE: Not currently in Block Editor (run BEDIT first).']);
      return;
    }
    if (doc.activeTraceId) {
      appendLogs(['BSAVE: Exit active TRACE before saving block edits.']);
      return;
    }
    const edited = doc.entities;
    if (wouldCreateBlockCycle(doc.blocks, sess.blockName, edited)) {
      appendLogs([`BSAVE: Cannot save block "${sess.blockName}" because it contains a circular block reference.`]);
      return;
    }
    const updatedDoc = saveBlockEditorSession(
      sess.savedDoc,
      sess.blockName,
      edited,
      sess.basePoint,
      doc.layers,
      doc.blocks,
      sess.fields,
    );
    if (updatedDoc === sess.savedDoc && edited.some(e => e.isoLinkId)) {
      const note = isoLinkText('modelOnly');
      appendLogs([note]);
      setFileNotice(commandHistoryLine(note, uiLang));
      return;
    }
    const isoSynced = syncIsoLinks(sess.savedDoc, updatedDoc);
    if (isoSynced.warnings.length > 0) appendLogs(isoSynced.warnings);
    const isoOnDrawing = isoSynced.warnings.filter(isoLinkShowsOnDrawing);
    if (isoOnDrawing.length > 0) {
      const last = isoOnDrawing[isoOnDrawing.length - 1];
      setEditNotice(isoLinkDisplayText(last, uiLang) ?? last);
    }
    if (isoSynced.blockedLinkId) return;
    const syncedDoc = refreshGroupedPartsLists(syncAssociativeHatches(syncAssociativeDimensions(isoSynced.doc, sess.savedDoc)));
    mutateTab((tab) => {
      const pushed = pushUndoToStack(tab.undoStack, sess.savedDoc, tab.undoControl, tab.undoGroupStarts, tab.undoMarks);
      if (tab.undoControl !== 'NONE') nameUndoStep(sess.savedDoc, 'Block Editor');
      return {
        ...tab,
        doc: syncedDoc,
        // Single clean undo snapshot holding pre-BEDIT document (honoring tab.undoControl & 80-entry cap!)
        undoStack: pushed.undoStack,
        undoGroupStarts: pushed.undoGroupStarts,
        undoMarks: pushed.undoMarks,
        redoStack: tab.undoControl === 'NONE' ? tab.redoStack : [],
        selectedIds: new Set(),
        beditSession: null,
        dirty: true,
        editRevision: tab.editRevision + 1,
      };
    });
    clearAllCommands();
    const savedBlock = updatedDoc.blocks[sess.blockName];
    appendLogs([`BSAVE: Saved ${describeBlockContents(savedBlock)} to "${sess.blockName}". All inserts updated.`]);
  }, [currentTab.beditSession, doc.activeTraceId, doc.blocks, doc.entities, doc.layers, mutateTab, clearAllCommands, appendLogs, uiLang]);

  // Two drawings can be editing identically named blocks at the same time.
  const setBeditCloseConfirm = useCallback((closeConfirm: boolean) => {
    mutateTab((tab) => tab.beditSession
      ? { ...tab, beditSession: { ...tab.beditSession, closeConfirm } }
      : tab);
  }, [mutateTab]);
  const handleCloseBedit = useCallback((force = false) => {
    const sess = currentTab.beditSession;
    if (!sess) {
      appendLogs(['BCLOSE: Not currently in Block Editor.']);
      return;
    }
    if (sess.dirty && !force) {
      // In-app confirmation in the BEDIT bar (visible, keyboard/mouse friendly, no browser dialog).
      setBeditCloseConfirm(true);
      appendLogs([`BCLOSE: Block "${sess.blockName}" has unsaved changes — choose Discard, Keep Editing or Save Block in the green Block Editor bar.`]);
      return;
    }
    mutateTab((tab) => ({
      ...tab,
      doc: sess.savedDoc,
      selectedIds: new Set(),
      beditSession: null,
    }));
    clearAllCommands();
    appendLogs([`BCLOSE: Cancelled geometry edit for block "${sess.blockName}".`]);
  }, [currentTab.beditSession, mutateTab, clearAllCommands, appendLogs, setBeditCloseConfirm]);

  const pdfTargetUnits = doc.settings.units;
  const handleImportPdfFile = useCallback(
    async (file: File, openedSource: CapturedSourceFile | null = null, origin?: SaveOrigin, contentHash?: string | null): Promise<true | Error> => {
      if (getAppUpdateState().status === 'installing') return true;
      try {
        checkVectorImportSize(file.size);
        const openedHash = contentHash === undefined ? await fileFingerprint(file) : contentHash;
        const bytes = new Uint8Array(await file.arrayBuffer());
        // pdf-import-side-01: which page and which drawing scale, before anything is drawn. Like Open of an SVG, the
        // new tab gets the units of the drawing the user is in, with true sizes.
        let info;
        try {
          info = await inspectPdfForImport(bytes);
        } catch (err) {
          if (/password|encrypted/i.test((err as Error).message)) {
            setFileNotice(trFmt('{file} is protected with a password, so Desk2D cannot read it. Save a copy without the password in a PDF reader, then import that copy.', { file: file.name }, uiLang));
          }
          throw err;
        }
        const first = await readPdfPages(bytes, [1]);
        if (getAppUpdateState().status === 'installing') return true;
        const targetUnits = pdfTargetUnits;
        const choice = await askPdfImport({ name: file.name, bytes, info, first, targetUnits });
        if (!choice) {
          appendLogs([`PDFIMPORT: "${file.name}" was not imported (cancelled).`]);
          return true;
        }
        appendLogs([`PDFIMPORT: Extracting vector paths & text from "${file.name}"...`]);
        const res = await readVectorPdf(bytes.buffer, file.name, { pages: choice.pages, scaleFactor: choice.scaleFactor, targetUnits });
        if (getAppUpdateState().status === 'installing') return true;
        const mode = await askFill(res.doc, file.name);
        if (!mode) {
          appendLogs([`Opening "${file.name}" was cancelled.`]);
          return true;
        }
        res.doc = cutOutlines(res.doc, mode);
        res.vectorCount = res.doc.entities.length - res.textCount;
        if (mode === 'outlines') res.fills.imported = 0;
        const scaleText = formatScale(res.scaleFactor);
        const pageText = res.pagesImported.length === 1 ? `page ${res.pagesImported[0]} of ${res.pageCount}` : `${res.pagesImported.length} pages side by side`;
        if (res.vectorCount + res.textCount === 0) {
          appendLogs([`PDFIMPORT: Nothing to import from "${file.name}" (the chosen pages have no lines or text).`]);
          setFileNotice(trFmt('{file}: the chosen page has no lines or text to import.', { file: file.name }, uiLang));
          return true;
        }
        const canvas = canvasRef.current;
        res.doc.camera = fitCameraForDoc(res.doc, canvas?.clientWidth || 900, canvas?.clientHeight || 600);
        const tab = makeFreshTab(res.doc, file.name, openedSource, origin, openedHash);
        setTabs((prev) => {
          const next = placeImportedTab(prev, tab);
          setActiveTabIdx(next.length - 1);
          return next;
        });
        clearAllCommands();
        recordUsageFileOpen('pdf');
        const summary = pdfFillSummary(res.fills, t => trUi(t, uiLang), (t, v) => trFmt(t, v, uiLang));
        appendLogs([
          `PDFIMPORT: Imported "${file.name}" (${res.pagesImported.length} ${res.pagesImported.length === 1 ? 'page' : 'pages'}, ${res.vectorCount} ${res.vectorCount === 1 ? 'vector' : 'vectors'}, ${res.textCount} ${res.textCount === 1 ? 'text' : 'texts'}).`,
          `PDFIMPORT: Used ${pageText} at ${scaleText} (${targetUnits}). Check a known length with DIST; Calibrate Scale (CALIBRATE) corrects it.`,
          ...pdfFillSummary(res.fills, t => t, (t, v) => trFmt(t, v, 'en')),
          ...(res.joinedTexts.pieces > 0
            ? [`PDFIMPORT: Joined ${res.joinedTexts.pieces} text pieces into ${res.joinedTexts.texts} ${res.joinedTexts.texts === 1 ? 'text' : 'texts'}.`]
            : []),
        ]);
        const localScale = formatScale(res.scaleFactor, trUi('en-US', uiLang));
        const scaleNotice = res.pagesImported.length === 1
          ? trFmt('Imported page {page} of {file} at {scale}. Check a known length, such as a wall, with Distance (DIST). If it is wrong, click Calibrate Scale and pick two points whose distance you know.',
            { page: res.pagesImported[0], file: file.name, scale: localScale }, uiLang)
          : trFmt('Imported {count} pages of {file} side by side at {scale}. Check a known length, such as a wall, with Distance (DIST). If it is wrong, click Calibrate Scale and pick two points whose distance you know.',
            { count: res.pagesImported.length, file: file.name, scale: localScale }, uiLang);
        const notice = summary.length > 1 ? [scaleNotice, ...summary].join('\n') : scaleNotice;
        calibrateNoticeRef.current = { notice, tabId: tab.tabId, ids: null };
        setFileNotice(notice);
        return true;
      } catch (err) {
        recordUsageFriction('import_failed_pdf');
        appendLogs([`PDFIMPORT error: ${(err as Error).message}`]);
        return err instanceof Error ? err : new Error();
      }
    },
    [appendLogs, clearAllCommands, placeImportedTab, askFill, askPdfImport, pdfTargetUnits, uiLang],
  );

  const handleImportAiFile = useCallback(
    async (file: File, openedSource: CapturedSourceFile | null = null, origin?: SaveOrigin, contentHash?: string | null): Promise<true | Error> => {
      if (getAppUpdateState().status === 'installing') return true;
      try {
        checkVectorImportSize(file.size);
        const openedHash = contentHash === undefined ? await fileFingerprint(file) : contentHash;
        appendLogs([`AIIMPORT: Extracting vector paths, curves & layers from "${file.name}"...`]);
        const res = await importAiToCadDocument(await file.arrayBuffer(), file.name);
        if (getAppUpdateState().status === 'installing') return true;
        const canvas = canvasRef.current;
        res.doc.camera = fitCameraForDoc(res.doc, canvas?.clientWidth || 900, canvas?.clientHeight || 600);
        setTabs((prev) => {
          const next = placeImportedTab(prev, makeFreshTab(res.doc, file.name, openedSource, origin, openedHash));
          setActiveTabIdx(next.length - 1);
          return next;
        });
        clearAllCommands();
        const curveParts: string[] = [];
        if (res.circleCount > 0) curveParts.push(`${res.circleCount} circle${res.circleCount === 1 ? '' : 's'}`);
        if (res.arcCount > 0) curveParts.push(`${res.arcCount} arc${res.arcCount === 1 ? '' : 's'}`);
        if (res.splineCount > 0) curveParts.push(`${res.splineCount} spline${res.splineCount === 1 ? '' : 's'}`);
        const curveDetail = curveParts.length > 0 ? ` (${curveParts.join(', ')})` : '';
        const formatLabel = res.format === 'pdf-compatible' ? 'PDF-compatible .ai' : 'Legacy PostScript .ai';
        const layerList = res.layers.length > 0 ? ` — ${res.layers.length} ${res.layers.length === 1 ? 'layer' : 'layers'}: ${res.layers.slice(0, 8).join(', ')}${res.layers.length > 8 ? '…' : ''}` : '';
        appendLogs([
          `AIIMPORT: Imported "${file.name}" [${formatLabel}] (${res.artboardCount} ${res.artboardCount === 1 ? 'artboard' : 'artboards'}, ${res.vectorCount} ${res.vectorCount === 1 ? 'vector' : 'vectors'}${curveDetail}, ${res.textCount} ${res.textCount === 1 ? 'text' : 'texts'}${layerList}).`,
          'Tip: Open Tools -> Illustrator -> Laser (or type AILASER) to auto-close gaps, merge overlaps, add stencil bridges, fit smooth arcs & export laser-ready DXF/SVG.',
          ...res.warnings.map((w) => `AIIMPORT warning: ${w}`),
        ]);
        return true;
      } catch (err) {
        appendLogs([`AIIMPORT error: ${(err as Error).message}`]);
        return err instanceof Error ? err : new Error();
      }
    },
    [appendLogs, clearAllCommands, placeImportedTab],
  );

  const recordVectorImport = useCallback((file: File, src: CapturedSourceFile | null, result: true | Error) => {
    setFailedOpenFile(result === true ? null : src);
    if (result !== true) {
      setDrawingFailures(prev => withOpenProblem(prev, drawingFailure(file.name, result, file.size)));
      drawingFailureSources.current.set(file.name, src);
    }
  }, []);

  /** Dedicated Import PDF / Import AI pickers: same original-file capture and failed-file bookkeeping as File > Open. */
  const runCapturedImport = useCallback(
    async (file: File, importer: (f: File, src: CapturedSourceFile | null) => Promise<true | Error>) => {
      if (getAppUpdateState().status === 'installing') return;
      const src = await captureOpenedSourceFile(file);
      recordVectorImport(file, src, await importer(file, src));
    },
    [recordVectorImport],
  );

  const handleAttachPdfUnderlay = useCallback(
    async (file: File) => {
      if (getAppUpdateState().status === 'installing') return;
      try {
        appendLogs([`PDFATTACH: Parsing "${file.name}" for live PDF underlay...`]);
        const parsed = await parsePdfPagesForUnderlay(await file.arrayBuffer());
        if (getAppUpdateState().status === 'installing') return;
        // billede-placering-01: offered at 1:1 on the cursor; the "Attached" line is logged when it is placed.
        const { entity } = createPdfUnderlayEntity(doc, {
          fileName: file.name,
          pages: parsed.pages,
          pageDimensions: parsed.pageDimensions,
          width: parsed.widthMm,
          height: parsed.heightMm,
          scale: 1 / mmPerUnit(doc.settings.units),
        });
        startUnderlayPlacement('PDFATTACH', entity);
        recordUsageFileOpen('pdf');
      } catch (err) {
        recordUsageFriction('import_failed_pdf');
        appendLogs([`PDFATTACH error: ${(err as Error).message}`]);
        if (/password|encrypted/i.test((err as Error).message)) {
          setFileNotice(trFmt('{file} is protected with a password, so Desk2D cannot read it. Save a copy without the password in a PDF reader, then import that copy.', { file: file.name }, uiLang));
        }
      }
    },
    [appendLogs, doc, startUnderlayPlacement, uiLang],
  );

  const handleSelectLanguage = useCallback(
    (language: AppLanguage) => {
      // Switch only once the new language is loaded (with its F1 Help when Help is open), so no screen mixes two
      // languages. Offline, a language that was never stored is not switched to: the current one stays, with a notice.
      const apply = () => {
        appendLogs([languageSwitchedLine(language)]);
        saveDefaults({ ...defaultsRef.current, language });
        rememberLanguageForOffline(language);
      };
      // Already loaded (English, or a language used before): switch at once, in the same click.
      if (isAppLanguageLoaded(language) && (dialog !== 'help' || getLoadedHelpLocale(language))) return apply();
      void Promise.all([loadAppLanguage(language), dialog === 'help' ? loadHelpLocale(language) : null]).then(([loaded]) => {
        if (!loaded) {
          setFileNotice(languageUnavailableNotice(language, uiLang));
          return;
        }
        apply();
      });
    },
    [appendLogs, dialog, saveDefaults, uiLang],
  );
  // A language chosen but not loaded yet (Settings › Save, or one that could not be fetched at start): fetch it now and
  // show it. Only when it cannot be fetched (offline, never stored) say why, once per language.
  const [, setLanguageLoadTick] = useState(0);
  const languageNoticeShown = useRef(new Set<AppLanguage>());
  const languageStartChecked = useRef(false);
  useEffect(() => {
    const atStart = !languageStartChecked.current;
    languageStartChecked.current = true;
    if (chosenUiLang === uiLang) return;
    let live = true;
    void loadAppLanguage(chosenUiLang).then((loaded) => {
      if (!live) return;
      if (loaded) {
        rememberLanguageForOffline(chosenUiLang);
        setLanguageLoadTick((n) => n + 1);
        return;
      }
      if (languageNoticeShown.current.has(chosenUiLang)) return;
      languageNoticeShown.current.add(chosenUiLang);
      setFileNotice(atStart ? startupLanguageUnavailableNotice(chosenUiLang) : languageUnavailableNotice(chosenUiLang, uiLang));
    });
    return () => { live = false; };
  }, [chosenUiLang, uiLang]);

  const handleToggleLanguage = useCallback(() => {
    const idx = SUPPORTED_APP_LANGUAGES.indexOf(uiLang);
    const language = SUPPORTED_APP_LANGUAGES[(idx + 1) % SUPPORTED_APP_LANGUAGES.length];
    handleSelectLanguage(language);
  }, [handleSelectLanguage, uiLang]);

  /**
   * xref-lag-i-laglisten-01, »Reload all«: one file dialog for every Xref. Each chosen file reloads the Xref whose
   * file has that name (every insertion of it, keeping the host's `x|A` settings), all as one undo step.
   */
  const handleReloadAllXrefFiles = useCallback(
    async (files: File[]) => {
      const startTabId = currentTabIdRef.current;
      const groups = xrefLayerGroups(liveDocRef.current);
      const { matches, ambiguous, unknown } = planXrefReloads(groups, files);
      const fresh: Array<{ id: string; refDoc: CadDocument; name: string }> = [];
      const lines: string[] = [];
      for (const file of unknown) lines.push(historyLine('XREF: "{file}" is not attached in this drawing — skipped.', { file }));
      for (const { group, file } of matches) {
        try {
          const lower = file.name.toLowerCase();
          const refDoc = lower.endsWith('.dwg')
            ? (await parseDwg(await file.arrayBuffer(), file.name)).doc
            : lower.endsWith('.dxf')
              ? parseDxfBytesWithStats(new Uint8Array(await file.arrayBuffer()), file.name).doc
              : deserializeProject(await file.text(), file.name);
          fresh.push({ id: group.ids[0], refDoc, name: group.name });
        } catch (err) {
          lines.push(`XREF error: ${(err as Error).message}`);
        }
      }
      if (currentTabIdRef.current !== startTabId) return;
      const missing = groups.filter((g) => !ambiguous.includes(g.name) && !fresh.some((f) => f.name === g.name)).map((g) => g.name);
      if (fresh.length > 0) commitDocChange((d) => fresh.reduce((acc, f) => reloadXrefEntity(acc, f.id, f.refDoc), d), true, { undoLabel: 'Xref Manager' });
      appendLogs([
        historyLine('XREF: Reloaded {count} of {total} Xrefs.', { count: fresh.length, total: groups.length }),
        ...(missing.length ? [historyLine('XREF: No file chosen for {names}: they keep what they showed.', { names: missing.join(', ') })] : []),
        ...lines,
        ...(ambiguous.length ? [historyLine('XREF: Duplicate file names. Skipped {names}. Reload each file from its named row.', { names: ambiguous.join(', ') })] : []),
      ]);
    },
    [commitDocChange, appendLogs],
  );

  const handleAttachOrReloadXrefFile = useCallback(
    async (file: File) => {
      // Bind the attach to the drawing (and command state) it was started from: a large DWG can take a moment to parse.
      const startTabId = currentTabIdRef.current;
      const startCommand = activeCommandRef.current;
      // Bind "reload which Xref" to THIS file choice before any await — a second pick must not steal it.
      const reloadId = reloadXrefTargetIdRef.current;
      reloadXrefTargetIdRef.current = null;
      try {
        const lower = file.name.toLowerCase();
        let refDoc: CadDocument;
        let replacedLine: string | null = null;
        if (lower.endsWith('.dwg')) {
          const read = await parseDwg(await file.arrayBuffer(), file.name);
          refDoc = read.doc;
          replacedLine = openReplacementsLine(file.name, read.replaced);
        } else if (lower.endsWith('.dxf')) {
          const read = parseDxfBytesWithStats(new Uint8Array(await file.arrayBuffer()), file.name);
          refDoc = read.doc;
          replacedLine = openReplacementsLine(file.name, read.replaced);
        } else {
          refDoc = deserializeProject(await file.text(), file.name);
        }
        recordUsageFileOpen(lower);

        if (currentTabIdRef.current !== startTabId) {
          appendLogs([`XREF: "${file.name}" finished loading after you switched drawing — nothing was attached. Run XATTACH again in this drawing.`]);
          return;
        }

        if (reloadId) {
          const group = xrefLayerGroups(liveDocRef.current).find(g => g.ids.includes(reloadId));
          if (!group) return;
          commitDocChange((d) => reloadXrefEntity(d, reloadId, refDoc, file.name), true, { undoLabel: 'Xref Manager' });
          const target = group.name === file.name ? file.name : `${group.name} (${file.name})`;
          appendLogs([`XREF: Reloaded "${target}" (${refDoc.entities.length} objects).`, ...(replacedLine ? [replacedLine] : [])]);
          return;
        }

        const liveDoc = liveDocRef.current;
        if (liveDoc.activeSpace !== 'model') {
          appendLogs([`XATTACH: "${file.name}" loaded, but a layout is active now — click the "Model" tab and run XATTACH again.`]);
          return;
        }
        if (activeCommandRef.current !== startCommand) {
          appendLogs([`XATTACH: "${file.name}" loaded, but another command was started meanwhile — run XATTACH again to place it.`]);
          return;
        }
        // Mouse-first placement with ghost + OSNAP; Enter puts it at 0,0 so drawings sharing coordinates line up.
        // A drawing in other units is attached at its real size (kopi-enheder-01), about 0,0 like the paste.
        const unitPlan = planPasteUnits(clipboardUnitsOf(refDoc.settings), liveDoc.settings, undefined, 'XATTACH');
        // linjetype-skala-03 / xbind-lagfarver-01: the attached drawing's linetype lengths, as far as this drawing's rule
        // allows; a linetype this drawing names another length keeps the Xref's own as `X$0$NAME`.
        const { xref: xr, patterns: ltPatterns, definitions: ltDefinitions, note: ltNote } = createXrefWithLinetypes(liveDoc, refDoc, file.name, { x: 0, y: 0 }, unitPlan.factor);
        const placeState = createXrefPlaceState(xr, file.name, ltPatterns, ltDefinitions);
        setActiveCommand(placeState);
        // Move focus off the Ribbon/file picker so a plain Enter means "0,0" and never re-opens the picker.
        setTimeout(() => cliInputRef.current?.focus(), 0);
        appendLogs([
          ...(unitPlan.kind === 'same' ? [] : [unitPlan.line]),
          ...(ltNote ? [XATTACH_LINETYPE_NOTE] : []),
          ...(replacedLine ? [replacedLine] : []),
          `XATTACH: Loaded "${file.name}" (${xr.entities.length} objects). ${placeState.prompt}`,
        ]);
      } catch (err) {
        appendLogs([`XREF error: ${(err as Error).message}`]);
      }
    },
    [commitDocChange, appendLogs],
  );

  // Cross-drawing Clipboard operations (preserves referenced blocks, layers, associative links & staggered offset!)
  /** Text Desk2D put on the system clipboard with its last copy, once the browser accepted it. */
  const ownCopyTextRef = useRef<string | null>(null);
  const handleCopyClip = useCallback((cutSelection?: CadEntity[]) => {
    const ents = cutSelection ?? doc.entities.filter((e) => selectedIds.has(e.id));
    if (ents.length === 0) {
      appendLogs(['COPYCLIP: No objects selected.']);
      return;
    }
    const fields = currentTab.beditSession?.fields;
    const includesField = fields && ents.some(e => fields.has(e.id) || (e.type === 'text' && e.blockEditorFieldSourceId));
    if (includesField && !cutSelection) {
      appendLogs(['COPYCLIP: Block fields have unique names. Use Add Field to create another field.']);
      return;
    }
    setClipboard({
      entities: ents.map((e) => cloneEntity(e)),
      ...collectCopyTables(doc, ents),
      ...(!currentTab.beditSession ? collectClipboardLinks(doc, ents) : {}),
      cutFromBedit: includesField ? fields : undefined,
      groups: groupInfoOf(doc, ents),
      units: clipboardUnitsOf(doc.settings, currentTab.tabId),
      linetypes: clipboardLinetypesOf(doc.settings),
    });
    if (!cutSelection) appendLogs([`Copied ${ents.length} ${ents.length === 1 ? 'object' : 'objects'} to clipboard.`]);
    // Also mark the system clipboard, so a later Ctrl+V can tell whether something newer was copied elsewhere.
    // Until (or unless) the browser accepts it, Ctrl+V pastes Desk2D's own objects as before.
    const ownText = ownCopyClipboardText(ents.length, uiLang);
    ownCopyTextRef.current = null;
    try {
      void navigator.clipboard?.writeText(ownText).then(
        () => { ownCopyTextRef.current = ownText; },
        () => { /* no clipboard access: keep the in-app behaviour */ },
      );
    } catch { /* no clipboard API */ }
  }, [doc.entities, doc.blocks, doc.layers, doc.textStyles, doc.dimStyles, doc.settings, doc.constraints, doc.wireNets, doc.parameters, doc.groups, currentTab.tabId, currentTab.beditSession, selectedIds, appendLogs, uiLang]);

  const handleCutClip = useCallback(() => {
    if (activeCommand || doc.activeSpace !== 'model') return;
    if (doc.activeTraceId) {
      appendLogs(['TRACE mode active: base drawing is protected (read-only). Exit Trace to cut base geometry.']);
      return;
    }
    const split = splitLocked(doc, selectedIds);
    const ents = split.editable;
    if (ents.length === 0) {
      if (split.locked.length > 0) showLockedRefusalRef.current?.('CUTCLIP', split);
      else appendLogs(['CUTCLIP: No unlocked objects selected.']);
      return;
    }
    if (split.locked.length > 0) appendLogs([lockedSkippedLine('CUTCLIP', split.locked.length)]);
    handleCopyClip(ents);
    const rm = new Set(ents.map((e) => e.id));
    const erasedClones = ents.map((e) => cloneEntity(e));
    const erasedCons = (doc.constraints ?? []).filter((c) => c.entityIds.some((id) => rm.has(id)));
    const buffer = nextEraseBuffer(doc, null, { erasedEntities: erasedClones, erasedConstraints: erasedCons });
    mutateTab((tab) => withEraseBuffer(tab, buffer));
    commitDocChange(
      (d) => pruneOrphanedConstraints({ ...d, entities: d.entities.filter((e) => !rm.has(e.id)) }),
      true,
      { allowBlockFieldRemoval: true, undoLabel: 'Cut to Clipboard' },
    );
    setSelectedIds(new Set());
    appendLogs([`Cut ${ents.length} ${ents.length === 1 ? 'object' : 'objects'} to clipboard.`]);
  }, [activeCommand, doc, selectedIds, handleCopyClip, mutateTab, commitDocChange, setSelectedIds, appendLogs]);

  /** Why a copy cannot be pasted here (an English history line), or the block fields it restores. Checked before the
   *  copy goes on the cursor and again when it is pasted. `clipboard` is the copy as it will be pasted (units, names). */
  const pasteCheck = useCallback((clipboard: ClipboardPayload): { refused: string } | { fieldIds?: Set<string> } => {
    let fieldIds: Set<string> | undefined;
    const cutFromBedit = clipboard.cutFromBedit;
    if (cutFromBedit) {
      if (currentTab.beditSession?.fields !== cutFromBedit) {
        return { refused: 'PASTE: Paste cut block fields back into the Block Editor session they came from.' };
      }
      const cutFieldIds = new Set(clipboard.entities.filter(e => cutFromBedit.has(e.id) || (e.type === 'text' && e.blockEditorFieldSourceId)).map((e) => e.id));
      if (doc.entities.some((e) => cutFieldIds.has(e.id))) {
        return { refused: 'PASTE: A field from this clipboard is already in the block. Each field name can appear once.' };
      }
      fieldIds = cutFieldIds;
    }
    if (currentTab.beditSession) {
      const combinedBlocks = { ...doc.blocks, ...clipboard.blocks };
      if (wouldCreateBlockCycle(combinedBlocks, currentTab.beditSession.blockName, clipboard.entities)) {
        return { refused: `PASTE: Cannot paste objects referencing "${currentTab.beditSession.blockName}" inside its own Block Editor (circular reference).` };
      }
    }
    if (doc.activeTraceId && Object.keys(clipboard.blocks).some((bName) => !doc.blocks[bName])) {
      return { refused: 'TRACE mode active: cannot import new block definitions while in Trace. Exit Trace to paste external blocks.' };
    }
    return { fieldIds };
  }, [currentTab.beditSession, doc]);

  // External content (DXF/SVG text from the system clipboard) keeps its coordinates and never changes Desk2D's own clipboard.
  // Desk2D's own copy is moved by `at`, the point picked while placing it (indsaet-med-punkt-01), or not at all (PASTEORIG).
  // Coordinates are converted to this drawing's units when both drawings declare theirs (kopi-enheder-01).
  const pasteClipboardPayload = useCallback((copied: ClipboardPayload, at: PastePlacement | 'external'): CadEntity[] | null => {
    const external = at === 'external';
    // Objects from a drawing with other units keep their real size (kopi-enheder-01). Same units: untouched.
    const unitPlan = planPasteUnits(copied.units, doc.settings, currentTab.tabId);
    // "Wall" from the other drawing uses this drawing's "WALL", as a name spelled the same does (lag-navne-store-smaa-02).
    const fittedNames = fitIncomingTableNames(doc, scalePayloadForUnits(copied, unitPlan.factor, doc));
    const clipboard = fittedNames.incoming;
    const nameParts = pasteNameCaseParts(fittedNames.fromHost, fittedNames.changes);
    const namesLine = nameParts.length ? historyLine('PASTE: {list}.', { list: historyJoin(nameParts, '; ') }) : null;
    const check = pasteCheck(clipboard);
    if ('refused' in check) {
      appendLogs([check.refused]);
      return null;
    }
    const fieldIds = check.fieldIds;
    const dx = external ? 0 : at.dx;
    const dy = external ? 0 : at.dy;

    // linjetype-skala-03: dashes keep their length as far as this drawing's linetype rule allows (else one line says so).
    const samePasteTab = copied.units?.sourceKey !== undefined && copied.units.sourceKey === currentTab.tabId;
    const ltPlan = samePasteTab
      ? { ltscaleFactor: 1 }
      : planPasteLinetypes(copied.linetypes, doc.settings, unitPlan.factor, collectLinetypeKeys(clipboard.entities, clipboard.layers, clipboard.blocks));
    const ltFactor = Number.isFinite(ltPlan.ltscaleFactor) && ltPlan.ltscaleFactor > 0 ? ltPlan.ltscaleFactor : 1;
    const withLtscale = <E extends CadEntity>(e: E): E => (ltFactor === 1 ? e : { ...e, ltscale: (e.ltscale > 0 ? e.ltscale : 1) * ltFactor });

    // Shared clone+remap: remaps associative refs within pasted set, drops refs to unpasted originals, and assigns fresh groupIds!
    // Pasting a whole nested sheet into the same drawing (or at a new spot) gives the copied sheet its own fresh run ID
    // and shifted sheetBox; pasting nested parts at a new spot (dx/dy != 0) without their sheet frame clears sheetBox.
    const movedPaste = Math.abs(dx) > 1e-9 || Math.abs(dy) > 1e-9;
    const pastedFrames = new Set(
      clipboard.entities
        .filter((e) => e.nestCopy?.role === 'sheet' && typeof e.nestCopy.run === 'string' && e.nestCopy.run && typeof e.nestCopy.sheet === 'number')
        .map((e) => `${e.nestCopy!.run}:${e.nestCopy!.sheet}`),
    );
    const pastedRunMap = new Map<string, string>();
    const pastedIdMap = new Map<string, string>();
    let pastedIsoCount = 0;
    const pasted = cloneEntitySetWithRemap(
      clipboard.entities,
      (e) => {
        if (e.isoLinkId) pastedIsoCount++;
        const next = asPlainIsoCopy(withLtscale(translateEntity(cloneEntity(e, false), dx, dy)));
        const tag = next.nestCopy;
        if (!tag) return next;
        const key = typeof tag.run === 'string' && tag.run && typeof tag.sheet === 'number' ? `${tag.run}:${tag.sheet}` : '';
        if (key && pastedFrames.has(key) && (samePasteTab || movedPaste)) {
          let nextRun = pastedRunMap.get(tag.run);
          if (!nextRun) {
            nextRun = createId();
            pastedRunMap.set(tag.run, nextRun);
          }
          return {
            ...next,
            nestCopy: {
              ...tag,
              run: nextRun,
              ...(tag.sheetBox ? { sheetBox: { ...tag.sheetBox, x: tag.sheetBox.x + dx, y: tag.sheetBox.y + dy } } : {}),
            },
          };
        }
        if (movedPaste && tag.sheetBox && (!key || !pastedFrames.has(key))) {
          const { sheetBox: _drop, ...restTag } = tag;
          return { ...next, nestCopy: restTag };
        }
        return next;
      },
      fieldIds,
      pastedIdMap,
    );

    const pastedGroups = pastedGroupInfo(clipboard.entities, pasted, pastedIdMap, copied.groups);
    commitDocChange((d) => {
      if (d.activeTraceId) return { ...d, entities: [...d.entities, ...pasted] };
      // A name the drawing has, in any letter case, is the drawing's (lag-navne-store-smaa-02); new blocks get the
      // linetype scale of the pasted objects (linjetype-skala-03).
      const tables = addPastedTables(d, clipboard);
      let blocks = tables.blocks;
      if (ltFactor !== 1 && blocks !== d.blocks) {
        blocks = { ...blocks };
        for (const [bName, bDef] of Object.entries(blocks)) {
          if (!d.blocks[bName]) blocks[bName] = { ...bDef, entities: bDef.entities.map(withLtscale) };
        }
      }
      const links = !currentTab.beditSession
        ? remapClipboardAttachments(d, clipboard, pasted, pastedIdMap, unitPlan.factor, dx, dy)
        : null;
      return {
        ...d,
        ...tables,
        blocks,
        ...(ltPlan.patterns || ltPlan.definitions ? { settings: withPastedLinetypes(d.settings, ltPlan) } : {}),
        entities: [...d.entities, ...pasted],
        ...(Object.keys(pastedGroups).length ? { groups: { ...(d.groups ?? {}), ...pastedGroups } } : {}),
        ...(links?.constraints.length ? { constraints: [...(d.constraints ?? []), ...links.constraints] } : {}),
        ...(links?.wireNets.length ? { wireNets: [...(d.wireNets ?? []), ...links.wireNets] } : {}),
        ...(links?.addedParameters.length ? { parameters: [...(d.parameters ?? []), ...links.addedParameters] } : {}),
      };
    }, true, { undoLabel: 'Paste from Clipboard' });
    const unitLine = [
      ...(unitPlan.kind === 'same' ? [] : [unitPlan.line]),
      ...(ltPlan.note ? [PASTE_LINETYPE_NOTE] : []),
      ...(namesLine ? [namesLine] : []),
    ];
    if (!doc.activeTraceId) {
      setSelectedIds(new Set(pasted.map((e) => e.id)));
      appendLogs([`Pasted ${pasted.length} ${pasted.length === 1 ? 'object' : 'objects'}.`, ...unitLine]);
    } else {
      appendLogs([`Pasted ${pasted.length} ${pasted.length === 1 ? 'object' : 'objects'} into active Trace.`, ...unitLine]);
    }
    if (pastedIsoCount) {
      const note = isoLinkText('copyPlain', { n: pastedIsoCount });
      appendLogs([note]);
      setFileNotice(commandHistoryLine(note, editLangRef.current));
    }
    // Desk2D's own objects land where they were placed; a typed point or PASTEORIG can be outside the view, which
    // looks like nothing happened: then move the view to them. A copy placed partly outside the view stays as the user
    // put it (the view does not jump). DXF/SVG text frames its own result.
    if (!external && doc.activeSpace === 'model' && (!doc.tiledVports || doc.tiledVports === 'single')) {
      // The objects' own extents (boundsOfEntities adds margin and context, which would count as "outside").
      const pastedDoc = { ...doc, blocks: { ...clipboard.blocks, ...doc.blocks }, entities: pasted };
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const e of pasted) {
        const b = entityBBoxForReveal(e, pastedDoc);
        if (![b.minX, b.minY, b.maxX, b.maxY].every(Number.isFinite)) continue;
        minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY);
        maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
      }
      const canvas = canvasRef.current;
      if (Number.isFinite(minX) && canvas) {
        const cam = doc.camera;
        const halfW = (canvas.clientWidth || canvas.width) / 2 / cam.zoom;
        const halfH = (canvas.clientHeight || canvas.height) / 2 / cam.zoom;
        const partlyInView = minX <= cam.x + halfW && maxX >= cam.x - halfW && minY <= cam.y + halfH && maxY >= cam.y - halfH;
        if (!partlyInView) {
          const fit = fitWindowInCurrentCanvas(boundsToPaddedWindow({ minX, minY, maxX, maxY }, 20));
          handleZoomWindow(fit[0], fit[1]);
        }
      }
    }
    return pasted;
  }, [
    currentTab.tabId,
    currentTab.beditSession,
    doc,
    pasteCheck,
    commitDocChange,
    setSelectedIds,
    appendLogs,
    handleZoomWindow,
  ]);

  // Paste with nothing in Desk2D's own clipboard: a visible message in the UI language, with Open file… as the next step.
  const pasteOpenNoticeRef = useRef<string | null>(null);
  const showPasteNotice = useCallback((message: string, historyLine: string | null, offerOpen: boolean) => {
    pasteOpenNoticeRef.current = offerOpen ? message : null;
    if (historyLine) appendLogs([historyLine]);
    setFileNotice(message);
  }, [appendLogs]);
  const showPasteHelp = useCallback((content: ExternalPasteContent) => {
    showPasteNotice(externalPasteMessage(content, uiLang), externalPasteMessage(content, 'en'), true);
  }, [showPasteNotice, uiLang]);

  // Plain DXF or SVG source text from the system clipboard goes through the existing parsers and Desk2D's own paste.
  const pasteExternalText = useCallback((kind: ExternalPasteText, text: string) => {
    let source: CadDocument | null = null;
    let replaced: OpenReplacements | null = null;
    try {
      if (kind === 'dxf') {
        const read = parseDxfBytesWithStats(new TextEncoder().encode(text), 'Clipboard');
        source = read.doc;
        replaced = read.replaced;
      } else {
        source = importSvgToCadDocument(text, 'Clipboard', { targetUnits: doc.settings.units }).doc;
      }
    } catch {
      source = null;
    }
    const payload = source
      ? { ...payloadFromDocument(source), units: clipboardUnitsOf(source.settings), linetypes: clipboardLinetypesOf(source.settings) }
      : null;
    if (!source || !payload || payload.entities.length === 0) {
      showPasteNotice(externalPasteFailedMessage(kind, uiLang), externalPasteFailedMessage(kind, 'en'), true);
      return;
    }
    const pasted = pasteClipboardPayload(payload, 'external');
    if (!pasted) {
      showPasteNotice(
        trBi('Could not paste here. See the command history.', 'Kunne ikke indsætte her. Se kommandohistorikken.', uiLang),
        'Could not paste here. See the command history.',
        false,
      );
      return;
    }
    // A DXF without $INSUNITS reads as mm; only warn when the text states its units.
    // Declared units are converted (the history says so); only a DXF whose units are not known still needs a check.
    const unitPlan = planPasteUnits(payload.units, doc.settings);
    const unitsDiffer = kind === 'dxf' && /\$INSUNITS/.test(text.slice(0, 200_000)) && source.settings.units !== doc.settings.units
      && unitPlan.kind !== 'scaled';
    // What reading the text replaced: in the history line and in the notice, as Open says it.
    const replacedLine = pastedReplacementsLine(replaced);
    const doneMessage = externalPasteDoneMessage(kind, pasted.length, uiLang, unitsDiffer);
    showPasteNotice(replacedLine ? `${doneMessage}\n${commandHistoryLine(replacedLine, uiLang)}` : doneMessage, replacedLine, false);
    // The objects keep the other program's coordinates, so show where they landed.
    const pastedBlocks = unitPlan.kind === 'scaled' ? scalePayloadForUnits(payload, unitPlan.factor, doc).blocks : payload.blocks;
    const win = boundsOfEntities({ ...doc, blocks: { ...pastedBlocks, ...doc.blocks }, entities: pasted }, pasted.map((e) => e.id));
    if (win) {
      const fit = fitWindowInCurrentCanvas(boundsToPaddedWindow({ minX: win[0].x, minY: win[0].y, maxX: win[1].x, maxY: win[1].y }, 20));
      handleZoomWindow(fit[0], fit[1]);
    }
  }, [doc, uiLang, pasteClipboardPayload, showPasteNotice, handleZoomWindow]);

  /** SVGIMPORT: size question, then the objects join this drawing, selected and in view (AGENTS.md §7.3). */
  const handleSvgImportFile = useCallback(async (f: File) => {
    const svgText = await f.text();
    const targetUnits = doc.settings.units;
    const choice = await askSvgSize(f.name, svgText, targetUnits);
    if (!choice) {
      appendLogs([`SVGIMPORT: "${f.name}" was not imported (cancelled).`]);
      return;
    }
    const res = applySvgPaint(choice.base ?? await readVectorSvg(svgText, f.name.replace(/\.svg$/i, ''), {
      targetUnits, dpi: choice.dpi, scaleFactor: choice.scaleFactor,
    }), choice.paint);
    if (res.limit) {
      setFileNotice(svgLimitMessage(res.limit, (t, v) => trFmt(t, v, uiLang)));
      return;
    }
    commitDocChange((d) => {
      const merged: CadDocument = {
        ...d,
        layers: [
          ...d.layers,
          ...res.doc.layers.filter((nl) => !d.layers.some((el) => el.name === nl.name)),
        ],
        entities: [...d.entities, ...res.doc.entities],
      };
      return merged;
    }, true, { undoLabel: 'Import SVG' });
    recordUsageFileOpen('svg');
    appendLogs([
      `SVGIMPORT: Imported "${f.name}" (${res.entityCount} ${res.entityCount === 1 ? 'entity' : 'entities'}, ${res.layersCreated.length} ${res.layersCreated.length === 1 ? 'layer' : 'layers'}).`,
      ...svgImportSummary(res, (t) => t, (t, v) => trFmt(t, v, 'en'), 'en-US'),
      ...res.warnings.map((w) => `SVGIMPORT warning: ${w}`),
    ]);
    if (svgImportHasLosses(res)) {
      setFileNotice(svgImportSummary(res, (t) => trUi(t, uiLang), (t, v) => trFmt(t, v, uiLang), trUi('en-US', uiLang)).join('\n'));
    }
    const ids = res.doc.entities.map((e) => e.id);
    if (ids.length > 0) {
      setSelectedIds(new Set(ids));
      const win = boundsOfEntities({ ...doc, entities: res.doc.entities }, ids);
      if (win) {
        const fit = fitWindowInCurrentCanvas(boundsToPaddedWindow({ minX: win[0].x, minY: win[0].y, maxX: win[1].x, maxY: win[1].y }, 20));
        handleZoomWindow(fit[0], fit[1]);
      }
    }
  }, [doc, askSvgSize, commitDocChange, appendLogs, uiLang, setSelectedIds, handleZoomWindow]);

  // Desk2D's own copy goes on the cursor with a ghost and OSNAP; a click or a typed x,y places it (indsaet-med-punkt-01).
  // A command that was running waits and continues after the paste (or Esc), as after a transparent ZOOM.
  const pastePlacementRef = useRef<{ payload: ClipboardPayload; tabId: string } | null>(null);
  const startPastePlacement = useCallback((own: ClipboardPayload) => {
    if (doc.activeSpace !== 'model') {
      appendLogs(['PASTE: Switch to Model Space to paste geometry.']);
      return;
    }
    // The ghost, base point and unit note use the objects as they will be pasted: in this drawing's units.
    const unitPlan = planPasteUnits(own.units, doc.settings, currentTab.tabId);
    const scaled = scalePayloadForUnits(own, unitPlan.factor, doc);
    // A paste that would be refused (a field already back in the block, a circular block, new blocks in Trace) says so
    // now, before the user places anything.
    const check = pasteCheck(fitIncomingTableNames(doc, scaled).incoming);
    if ('refused' in check) {
      appendLogs([check.refused]);
      return;
    }
    const fromOtherDrawing = own.units?.sourceKey !== currentTab.tabId;
    const state = createPastePlacementState({
      entities: scaled.entities,
      blocks: scaled.blocks,
      unitNotice: unitPlan.kind === 'same' ? null : unitPlan.line,
      offerOriginal: fromOtherDrawing,
    }, doc);
    if (!state) {
      // Nothing with a size to put on the cursor: paste it where it was copied.
      pasteClipboardPayload(own, { dx: 0, dy: 0 });
      return;
    }
    pastePlacementRef.current = { payload: own, tabId: currentTab.tabId };
    const running = activeCommandRef.current;
    if (running && running.name !== PASTE_PLACE_CMD) setSuspendedStack((prev) => [...prev, running]);
    setActiveCommand(state);
  }, [doc, currentTab.tabId, appendLogs, pasteCheck, pasteClipboardPayload]);

  /** PASTEORIG: Desk2D's own copy from another drawing at the coordinates it was copied from (no point to pick). */
  const handlePasteOrig = useCallback(() => {
    if (doc.activeSpace !== 'model') {
      appendLogs(['PASTE: Switch to Model Space to paste geometry.']);
      return;
    }
    const own = clipboard && clipboard.entities.length > 0 ? clipboard : null;
    if (!own) {
      showPasteHelp('unknown');
      return;
    }
    if (own.units?.sourceKey === currentTab.tabId) {
      appendLogs([PASTEORIG_SAME_DRAWING]);
      return;
    }
    pasteClipboardPayload(own, { dx: 0, dy: 0 });
  }, [doc.activeSpace, clipboard, currentTab.tabId, appendLogs, showPasteHelp, pasteClipboardPayload]);

  const handlePasteClip = useCallback(() => {
    if (doc.activeSpace !== 'model') {
      appendLogs(['PASTE: Switch to Model Space to paste geometry.']);
      return;
    }
    const own = clipboard && clipboard.entities.length > 0 ? clipboard : null;
    const ownText = ownCopyTextRef.current;
    // Desk2D's own copy with no mark on the system clipboard: nothing newer can be told apart, paste it (no prompt).
    if (own && ownText === null) {
      startPastePlacement(own);
      return;
    }
    // The Paste menu, ribbon button and PASTE command read the system clipboard (the browser may ask once).
    let reading: Promise<string>;
    try {
      reading = navigator.clipboard?.readText ? navigator.clipboard.readText() : Promise.reject(new Error('no clipboard'));
    } catch (err) {
      reading = Promise.reject(err);
    }
    void reading.then((t) => t, () => null).then((text) => {
      const choice = choosePasteSource(text, Boolean(own), ownText);
      if (choice.use === 'own' && own) startPastePlacement(own);
      else if (choice.use === 'text') pasteExternalText(choice.kind, choice.text);
      else showPasteHelp(choice.use === 'help' ? choice.content : 'unknown');
    });
  }, [clipboard, doc.activeSpace, appendLogs, showPasteHelp, startPastePlacement, pasteExternalText]);
  const handlePasteClipRef = useRef(handlePasteClip);
  handlePasteClipRef.current = handlePasteClip;

  // Ctrl+V lets the browser deliver the system clipboard as a paste event when Desk2D's own clipboard is empty,
  // or when Desk2D marked the system clipboard with its own copy (then newer content from another program wins).
  const externalPasteRef = useRef<{ at: number; timer: number; own: ClipboardPayload | null; ownText: string | null } | null>(null);
  const beginExternalPaste = useCallback((own: ClipboardPayload | null = null, ownText: string | null = null) => {
    if (externalPasteRef.current) window.clearTimeout(externalPasteRef.current.timer);
    // No paste event (for example a WebView without clipboard access): paste Desk2D's own objects, or answer visibly.
    const timer = window.setTimeout(() => {
      if (!externalPasteRef.current) return;
      externalPasteRef.current = null;
      if (own) startPastePlacement(own);
      else showPasteHelp('unknown');
    }, 600);
    externalPasteRef.current = { at: performance.now(), timer, own, ownText };
  }, [showPasteHelp, startPastePlacement]);
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const pending = externalPasteRef.current;
      if (!pending) return;
      externalPasteRef.current = null;
      window.clearTimeout(pending.timer);
      if (performance.now() - pending.at > 1500) return;
      // Never let the text land in the command line.
      e.preventDefault();
      const data = readPasteEventData(e.clipboardData);
      // Desk2D's own copy is still on the system clipboard, or the browser gave no clipboard data to compare.
      if (pending.own && (data.kind === 'unknown' || (pending.ownText !== null && isOwnCopyOnClipboard(e.clipboardData, pending.ownText)))) {
        startPastePlacement(pending.own);
        return;
      }
      // Desk2D's own copy text was replaced by something the browser cannot read (for example CAD objects of
      // another program): that newer copy wins, so explain it instead of pasting the older Desk2D objects.
      if (pending.own && data.kind === 'empty') {
        showPasteHelp('foreign');
        return;
      }
      if (data.kind === 'dxf' || data.kind === 'svg') pasteExternalText(data.kind, data.text);
      else showPasteHelp(data.kind);
    };
    window.addEventListener('paste', onPaste, true);
    return () => window.removeEventListener('paste', onPaste, true);
  }, [pasteExternalText, showPasteHelp, startPastePlacement]);

  // Apply CommandActionResult uniformly
  const publishOutcome = useCallback(
    (raw: Omit<CommandOutcomeBanner, 'id'>, sourceDoc: CadDocument = doc) => {
      const id = ++outcomeSeqRef.current;
      let bounds = raw.bounds ?? null;
      if (!bounds) {
        const ids = raw.changedIds ?? [];
        const pts = raw.gapPoints ?? [];
        const removedBounds =
          raw.removedEntities && raw.removedEntities.length > 0
            ? raw.removedEntities
                .map((e) => entityBBoxForReveal(e, sourceDoc))
                .filter((b): b is NonNullable<typeof b> => Boolean(b))
            : [];
        const entityWin = ids.length > 0 || pts.length > 0 ? boundsOfEntities(sourceDoc, [...ids], [...pts]) : null;
        let minX = entityWin ? entityWin[0].x : Infinity;
        let minY = entityWin ? entityWin[0].y : Infinity;
        let maxX = entityWin ? entityWin[1].x : -Infinity;
        let maxY = entityWin ? entityWin[1].y : -Infinity;
        for (const rb of removedBounds) {
          if (rb.minX < minX) minX = rb.minX;
          if (rb.minY < minY) minY = rb.minY;
          if (rb.maxX > maxX) maxX = rb.maxX;
          if (rb.maxY > maxY) maxY = rb.maxY;
        }
        if (Number.isFinite(minX) && Number.isFinite(maxX)) {
          bounds = { minX, minY, maxX, maxY };
        }
      }
      const next: CommandOutcomeBanner = {
        ...raw,
        id,
        bounds,
        tabId: raw.tabId ?? currentTab.tabId,
        auditEntities: raw.audit ? sourceDoc.entities : undefined,
      };
      setCommandOutcome(next);
      // Keep the measured gap and repair action when JOIN already has one.
      if (raw.cmd === 'JOIN' && raw.changedIds?.length && !raw.gapPoints?.length) {
        const markers = joinOpenEndMarkers(sourceDoc.entities, raw.changedIds, uiLang);
        if (markers.length) {
          setUxOverlay({
            gapFor: { command: 'JOIN', tabId: currentTab.tabId, whenIdle: true },
            markers,
            activeIndex: 0,
          });
        } else {
          setUxOverlay(withoutGapMarks);
        }
      }
      const hasFlashGeom =
        (raw.removedEntities && raw.removedEntities.length > 0) ||
        (raw.changedIds && raw.changedIds.length > 0) ||
        (raw.gapPoints && raw.gapPoints.length > 0);
      if (hasFlashGeom) {
        const flashStarted = performance.now();
        const flashDuration = raw.gapPoints && raw.gapPoints.length > 0 && raw.zero ? 2800 : 1500;
        setUxOverlay((prev) => ({
          ...(prev ?? {}),
          flash: {
            removedEntities: raw.removedEntities,
            changedIds: raw.changedIds,
            gapPoints: raw.gapPoints,
            bounds,
            startedAt: flashStarted,
            durationMs: flashDuration,
          },
        }));
      } else if (raw.cmd === 'BOUNDARY') {
        // A second, ambiguous pick must not keep pointing at the previous gap.
        setUxOverlay((prev) => (prev?.flash ? { ...prev, flash: null } : prev));
      }
    },
    [doc, currentTab.tabId, uiLang],
  );
  publishOutcomeRef.current = publishOutcome;

  const handlePowerTrim = useCallback(
    (strokePts: Point2D[], extendMode: boolean) => {
      const cmd = extendMode ? 'EXTEND' : 'TRIM';
      const cuttingEdgeIds =
        activeCommand?.entityIds && activeCommand.entityIds.length > 0
          ? new Set(activeCommand.entityIds)
          : undefined;
      const previewRes = powerTrimAlongStroke(doc, strokePts, { extendMode, cuttingEdgeIds, resolvePair: resolveSplitPair });
      if (previewRes.modifiedCount === 0) {
        const msg = extendMode
          ? 'EXTEND: Nothing along the drag could be extended.'
          : 'TRIM: Nothing along the drag could be trimmed.';
        appendLogs([msg]);
        publishOutcome({ cmd, summary: msg, tone: 'warn', zero: true }, doc);
        return;
      }
      let count = 0, removed = 0, detached = 0;
      let affectedIds: string[] = [];
      commitDocChange(
        (d) => {
          const res = powerTrimAlongStroke(d, strokePts, { extendMode, cuttingEdgeIds, resolvePair: resolveSplitPair });
          removed = res.removed ?? 0;
          detached = res.detached ?? 0;
          count = res.modifiedCount;
          affectedIds = res.affectedIds;
          return count > 0 ? res.doc : d;
        },
        true,
        {
          undoLabel: extendMode ? 'Extend' : 'Trim',
          onOutcome: (applied, rejected, finalDoc) => {
            if (!applied || rejected || count <= 0) return;
            setActiveCommand((cur) => recordRepeatingCommandStep(cur));
            appendLogs([
              `PowerTrim (${extendMode ? 'EXTEND' : 'TRIM'}): ${extendMode ? 'Extended' : 'Trimmed'} ${count} segment(s) in one undoable stroke.`,
              ...splitWarnings(removed, detached),
            ]);
            const activeTabNow = tabsRef.current.find((t) => t.tabId === currentTab.tabId);
            const depthNow = activeTabNow
              ? (activeTabNow.beditSession ? activeTabNow.beditSession.undoStack.length : activeTabNow.undoStack.length)
              : undefined;
            const summary = extendMode
              ? count === 1 ? 'Extended 1 segment.' : `Extended ${count} segments.`
              : count === 1 ? 'Trimmed 1 segment.' : `Trimmed ${count} segments.`;
            publishOutcome(
              { cmd, summary, tone: 'success', changedIds: affectedIds, undoDepth: depthNow },
              finalDoc ?? doc,
            );
          },
        },
      );
    },
    [activeCommand, appendLogs, commitDocChange, currentTab.tabId, doc, publishOutcome],
  );

  // stregtype-indgang-01: Home › Linetype. With objects selected it changes them (one Ctrl+Z), with nothing selected it
  // sets the linetype of the next lines. The result bar says which, and explains a pattern that cannot show on screen.
  const linetypeState = useMemo(() => linetypeChoiceState(doc, selectedIds), [doc, selectedIds]);
  const handleChooseLinetype = useCallback(
    (lt: LinetypeName) => {
      const name = trUi(linetypeLabel(lt), uiLang, 'linetype');
      const state = linetypeChoiceState(doc, selectedIds);
      if (state.target === 'next') {
        commitDocChange((d) => withCurrentLinetype(d, lt), false);
        publishOutcome({
          cmd: 'LINETYPE',
          summary: lt === 'BYLAYER'
            ? trUi('New lines follow their layer again.', uiLang)
            : trFmt('New lines will be {name}. Choose {byLayer} to follow the layer again.', { name, byLayer: trUi('ByLayer', uiLang, 'linetype') }, uiLang),
          tone: 'info',
        });
        return;
      }
      if (state.count === 0) {
        publishOutcome({ cmd: 'LINETYPE', summary: trUi('The selected objects are on locked layers. Unlock the layer to change them.', uiLang), tone: 'warn', zero: true });
        return;
      }
      const ids = new Set(selectedIds);
      if (applyLinetypeToSelection(doc, ids, lt).changedIds.length === 0) {
        // Nothing to change: say so instead of a silent click (no undo step).
        publishOutcome({
          cmd: 'LINETYPE',
          summary: state.count === 1
            ? trFmt('The selected object is already {name}.', { name }, uiLang)
            : trFmt('The {count} selected objects are already {name}.', { count: state.count, name }, uiLang),
          tone: 'info',
          zero: true,
        });
        return;
      }
      let changed: string[] = [];
      commitDocChange(
        (d) => {
          const r = applyLinetypeToSelection(d, ids, lt);
          changed = r.changedIds;
          return r.doc;
        },
        true,
        {
          undoLabel: 'Linetype',
          onOutcome: (applied, rejected, finalDoc) => {
            if (!applied || rejected) return;
            const after = finalDoc ?? doc;
            const tabNow = tabsRef.current.find((t) => t.tabId === currentTab.tabId);
            const depth = tabNow ? (tabNow.beditSession ? tabNow.beditSession.undoStack.length : tabNow.undoStack.length) : undefined;
            // Every selected object that is not on a locked layer now has this linetype (some may have had it already).
            const count = state.count;
            const done = count === 1
              ? trFmt('1 object is now {name}.', { name }, uiLang)
              : trFmt('{count} objects are now {name}.', { count, name }, uiLang);
            const locked = state.locked > 0 ? ' ' + trFmt('{count} on locked layers were not changed.', { count: state.locked }, uiLang) : '';
            const shownIds = changed.length > 0 ? changed : [...ids];
            // Show, Open in Properties and Previous selection (P) all give back exactly what was selected.
            const reselectIds = [...ids];
            const reason = linetypeSolidReason(after, shownIds, after.camera.zoom);
            // The selection is drawn dashed: clear it so the new linetype shows at once.
            setSelectedIds(new Set());
            const reselect = {
              label: trUi('Open in Properties', uiLang),
              tone: 'primary' as const,
              testId: 'outcome-linetype-properties-btn',
              onClick: () => {
                setCommandOutcome(null);
                setSelectedIds(new Set(reselectIds));
                openPropsPanel();
              },
            };
            publishOutcome(
              {
                cmd: 'LINETYPE',
                summary: reason === 'short'
                  ? `${done} ${trFmt('{name} looks like a full line here: the line is shorter than one dash. Make the pattern smaller with {field} in Properties.', { name, field: trUi('LT Scale', uiLang, 'prop') }, uiLang)}${locked}`
                  : reason === 'fine'
                    ? `${done} ${trFmt('{name} looks like a full line at this zoom: the pattern is too small to show. Zoom in, or make the pattern larger with {field} in Properties.', { name, field: trUi('LT Scale', uiLang, 'prop') }, uiLang)}${locked}`
                    : done + locked,
                tone: reason || state.locked > 0 ? 'warn' : 'success',
                scopeLabel: 'Selection',
                changedIds: shownIds,
                selectOnShow: reselectIds,
                undoDepth: depth,
                ...(reason ? { persistent: true, extraAction: reselect } : {}),
              },
              after,
            );
          },
        },
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doc, selectedIds, uiLang, commitDocChange, publishOutcome, setSelectedIds, openPropsPanel, currentTab.tabId],
  );

  // hulantal-foraeldet-01: when a counted hole changes size, moves outside the part, or a new hole size is drawn
  // inside a SMARTDIM'd part, inform the user immediately with a 1-click button to dimension it.
  useEffect(() => {
    if (!pendingHoleNotice) return;
    const { notices, doc: noticeDoc } = pendingHoleNotice;
    setPendingHoleNotice(null);
    if (notices.length === 0) return;
    const first = notices[0];
    const allHoleIds = Array.from(new Set(notices.flatMap((n) => n.holeIds)));
    const fmtDia = (v: number) => String(Number(v.toFixed(Math.min(2, Math.max(0, noticeDoc.dimStyle.precision)))));
    const dia = fmtDia(first.diameter);
    const prevDia = first.previousDiameter !== undefined ? fmtDia(first.previousDiameter) : dia;
    const count = allHoleIds.length;
    const summary =
      first.kind === 'resized'
        ? count === 1
          ? trFmt('1 hole changed to Ø{dia} and is no longer counted in Ø{prev}. It has no diameter dimension.', { dia, prev: prevDia }, uiLang)
          : trFmt('{count} holes changed size and are no longer counted in Ø{prev}. They have no diameter dimension.', { count, prev: prevDia }, uiLang)
        : first.kind === 'movedOut'
          ? count === 1
            ? trFmt('1 hole moved outside the part and is no longer counted in Ø{prev}. It has no diameter dimension.', { prev: prevDia }, uiLang)
            : trFmt('{count} holes moved outside the part and are no longer counted in Ø{prev}. They have no diameter dimension.', { count, prev: prevDia }, uiLang)
          : count === 1
            ? trFmt('New Ø{dia} hole in the part has no diameter dimension.', { dia }, uiLang)
            : trFmt('{count} new holes in the part have no diameter dimension.', { count }, uiLang);
    const actionLabelFor = (lang: AppLanguage) =>
      notices.length === 1 && first.holeIds.length === 1
        ? trFmt('Add Ø{dia} dimension', { dia }, lang)
        : notices.length === 1
          ? trFmt('Add {count}x Ø{dia} dimension', { count: first.holeIds.length, dia }, lang)
          : trFmt('Dimension {count} holes', { count }, lang);
    publishOutcome(
      {
        cmd: 'SMARTDIM',
        tone: 'warn',
        persistent: true,
        summary,
        changedIds: allHoleIds,
        extraAction: {
          label: actionLabelFor(uiLang),
          labelForLang: actionLabelFor,
          tone: 'primary',
          testId: 'outcome-add-hole-dim-btn',
          onClick: () => {
            let totalAdded: string[] = [];
            commitDocChange(
              (d) => {
                let cur = d;
                const added: string[] = [];
                for (const n of notices) {
                  const r = createHoleCalloutDimensions(cur, n);
                  cur = r.doc;
                  added.push(...r.addedIds);
                }
                totalAdded = added;
                return cur;
              },
              true,
              {
                undoLabel: `Add Ø${dia} hole dimension`,
                onOutcome: (applied, rejected) => {
                  if (!applied || rejected) return;
                  setCommandOutcome(null);
                  if (totalAdded.length > 0) {
                    appendLogs([
                      totalAdded.length === 1
                        ? `SMARTDIM: Added 1 diameter dimension (Ø${dia}).`
                        : `SMARTDIM: Added ${totalAdded.length} diameter dimensions.`,
                    ]);
                  }
                },
              },
            );
          },
        },
      },
      noticeDoc,
    );
  }, [pendingHoleNotice, uiLang, publishOutcome, commitDocChange, appendLogs]);

  // maal-paa-valgt-lag-01: new dimensions that did not go on the current layer. The banner shows where they went, and
  // one click moves exactly those dimensions to the layer that is current at the click (one Ctrl+Z puts them back).
  // Pairs (current layer → dimension layer) whose note the result bar already showed, per drawing tab.
  const dimLayerOutcomesShownRef = useRef(new Map<string, Set<string>>());
  const dimLayerMoveAction = useCallback(
    (cmd: string, ids: readonly string[]): CommandOutcomeAction | undefined => {
      if (ids.length === 0) return undefined;
      return {
        label: trUi('Move to current layer', uiLang),
        labelForLang: (lang) => trUi('Move to current layer', lang),
        tone: 'primary',
        testId: 'outcome-dim-layer-move-btn',
        onClick: () => {
          const idSet = new Set(ids);
          let target = '';
          let moved = 0;
          commitDocChange(
            (d) => {
              target = d.currentLayer;
              const r = moveToLayer(d, idSet, target);
              moved = r?.moved ?? 0;
              return r && r.moved > 0 ? r.doc : d;
            },
            true,
            {
              undoLabel: 'Move to current layer',
              onOutcome: (applied, rejected, finalDoc) => {
                if (!applied || rejected) return;
                const line = moved > 0
                  ? historyLineCount(moved, DIM_LAYER_MOVED_ONE, DIM_LAYER_MOVED, { cmd, layer: target })
                  : historyLine(DIM_LAYER_MOVE_REFUSED, { cmd, layer: target });
                appendLogs([line]);
                publishOutcome({ cmd, summary: line, tone: moved > 0 ? 'success' : 'warn', changedIds: moved > 0 ? [...ids] : undefined }, finalDoc ?? doc);
              },
            },
          );
        },
      };
    },
    [uiLang, commitDocChange, appendLogs, publishOutcome, doc],
  );

  // mine-blokke-valg-01: right after BLOCK, one click in the result bar saves the new block to My Blocks (no dialog;
  // only a name My Blocks already uses for a different block asks Replace / Keep both, as in the Symbol Library).
  const saveBlockToMyBlocks = useCallback(
    (name: string) => {
      const d = liveDocRef.current;
      const say = (line: string, tone: 'success' | 'info' | 'warn') => {
        appendLogs([line]);
        publishOutcome({ cmd: 'BLOCK', summary: line, tone, ...(tone === 'warn' ? { persistent: true } : {}) }, d);
      };
      if (!d.blocks[name]) {
        say(historyLine('BLOCK: "{name}" is no longer in this drawing, so it was not saved to My Blocks.', { name }), 'warn');
        return;
      }
      const entry = entryFromDrawing(d, name, createId('myblk'), new Date().toISOString());
      const finish = (choice: 'replace' | 'keep') => {
        const library = readMyBlocks();
        const plan = planSave(library, [entry]);
        if (plan.unchanged.length > 0) {
          say(historyLine('BLOCK: "{name}" is already in My Blocks.', { name }), 'info');
          return;
        }
        const next = applySave(library, plan, choice);
        const result = writeMyBlocks(next);
        if (!result.ok) {
          say(result.reason === 'quota'
            ? historyLine('BLOCK: "{name}" was not saved: there is no room left for My Blocks on this computer. Delete blocks you no longer use from My Blocks, or save them to a file.', { name })
            : historyLine('BLOCK: "{name}" was not saved: this browser does not allow My Blocks to be stored on this computer.', { name }), 'warn');
          return;
        }
        const saved = next.find((e) => e.id === entry.id)?.name ?? name;
        say(saved === name
          ? historyLine('BLOCK: Saved "{name}" to My Blocks. It is now in every drawing on this computer.', { name })
          : historyLine('BLOCK: Saved "{name}" to My Blocks as "{saved}". It is now in every drawing on this computer.', { name, saved }), 'success');
      };
      const plan = planSave(readMyBlocks(), [entry]);
      if (plan.conflicts.length === 0) {
        finish('keep');
        return;
      }
      setConfirmRequest({
        title: trUi('Block name already in My Blocks', uiLang, 'tekstfejl'),
        message: trFmt('My Blocks already has a different block called {names}.', { names: `“${name}”` }, uiLang, 'tekstfejl'),
        detail: trUi('Replace puts the new block in its place. Keep both adds the new block under a new name.', uiLang, 'tekstfejl'),
        confirmLabel: trUi('Keep both', uiLang, 'tekstfejl'),
        secondaryLabel: trUi('Replace', uiLang),
        cancelLabel: trUi('Cancel', uiLang),
        onConfirm: () => finish('keep'),
        onSecondary: () => finish('replace'),
      });
    },
    [appendLogs, publishOutcome, uiLang],
  );

  // mine-blokke-valg-01: INSERT › Fetch blocks from a file. The file is read here, with the readers OPEN uses, but it
  // is not opened as a drawing: no tab, no recent file, no usage count, and nothing changes until blocks are fetched.
  const readBlockSourceFile = useCallback(async (file: File): Promise<CadDocument> => {
    const lower = file.name.toLowerCase();
    if (!/\.(dwg|dxf|f2d)$/.test(lower)) throw new Error('not-a-drawing');
    const buf = await file.arrayBuffer();
    if (lower.endsWith('.dwg')) return (await parseDwg(buf, file.name)).doc;
    if (lower.endsWith('.dxf')) {
      // A DXF saved as UTF-16 is read as UTF-8; a binary DWG saved as .dxf is read as DWG (as OPEN does).
      const bytes = utf16ToUtf8(new Uint8Array(buf)) ?? new Uint8Array(buf);
      return looksLikeBinaryDwg(bytes) ? (await parseDwg(buf, file.name)).doc : parseDxfBytesWithStats(bytes, file.name).doc;
    }
    return deserializeProject(decodeDrawingText(buf), file.name.replace(/\.f2d$/i, ''));
  }, []);

  /** Fetch the ticked blocks of another file into the drawing: one Undo step; nothing is placed. Returns their names here. */
  const fetchBlocksFromFile = useCallback(
    (source: CadDocument, names: readonly string[], choice: 'replace' | 'keep', fileName: string): { roots: string[]; inner: string[] } | null => {
      const d = liveDocRef.current;
      const units = fetchUnits(d, source);
      const plan = planBlockImport(d, source, names, choice, units.factor);
      if (plan.roots.length === 0) return null;
      // The blocks inside the fetched ones that came in with them (new to this drawing, or renamed when kept apart).
      const inner = Object.keys(plan.defs).filter((n) => !plan.roots.includes(n));
      if (Object.keys(plan.defs).length > 0 || plan.layers.length > 0) {
        commitDocChange(
          (doc) => ({ ...doc, blocks: { ...doc.blocks, ...plan.defs }, layers: plan.layers.length ? [...doc.layers, ...plan.layers] : doc.layers }),
          true,
          { undoLabel: 'Fetch blocks from a file' },
        );
      }
      appendLogs([
        historyLineCount(plan.roots.length, 'INSERT: Fetched 1 block from "{file}": {names}.', 'INSERT: Fetched {count} blocks from "{file}": {names}.', { file: fileName, names: plan.roots.join(', ') }),
        ...(inner.length > 0 ? [historyLine('INSERT: The blocks inside came along too: {names}.', { names: inner.join(', ') })] : []),
        ...(units.kind === 'scaled'
          ? [historyLine('INSERT: Converted the blocks to the unit of this drawing ({from} → {to}).', { from: historyPart(UNIT_NAMES[units.from]), to: historyPart(UNIT_NAMES[units.to]) })]
          : []),
      ]);
      return { roots: plan.roots, inner };
    },
    [commitDocChange, appendLogs],
  );

  // maal-modtaget-kobling-01: warn once per drawing when MOVE/STRETCH/ROTATE/SCALE leaves unlinked dimensions behind,
  // with 1-click "Show" and "Link dimensions". Reset suppression when the user clicks "Link dimensions".
  const unlinkedDimNoticeSuppressedRef = useRef(new Set<string>());
  const unlinkedDimLinkAction = useCallback(
    (analysis: UnlinkedDimEditAnalysis, docId: string, tabId: string): CommandOutcomeAction => ({
      label: linkDimensionsActionLabel(uiLang),
      labelForLang: linkDimensionsActionLabel,
      tone: 'primary',
      testId: 'outcome-link-dims-btn',
      onClick: () => {
        clearUnlinkedDimBannerSuppression(unlinkedDimNoticeSuppressedRef.current, docId);
        let res: ReturnType<typeof applyUnlinkedDimensionLinks> | null = null;
        commitDocChange(
          (d) => {
            res = applyUnlinkedDimensionLinks(d, analysis, syncAssociativeDimensions);
            return res.linkedIds.length > 0 ? res.doc : d;
          },
          true,
          {
            undoLabel: 'Link dimensions',
            onOutcome: (applied, rejected, finalDoc) => {
              if (rejected || !res) return;
              const linked = res.linkedIds.length;
              const ambiguous = res.ambiguousIds.length;
              appendLogs([unlinkedDimsLinkedHistoryLine(analysis.cmd, linked, ambiguous)]);
              if (applied && linked > 0) {
                const activeTabNow = tabsRef.current.find((t) => t.tabId === tabId);
                const depthNow = activeTabNow
                  ? (activeTabNow.beditSession ? activeTabNow.beditSession.undoStack.length : activeTabNow.undoStack.length)
                  : undefined;
                publishOutcome(
                  {
                    cmd: analysis.cmd,
                    summary: unlinkedDimsLinkedText(linked, ambiguous, 'en'),
                    summaryForLang: (l) => unlinkedDimsLinkedText(linked, ambiguous, l),
                    tone: ambiguous > 0 ? 'warn' : 'success',
                    changedIds: ambiguous > 0 ? res.ambiguousIds : res.linkedIds,
                    undoDepth: depthNow,
                    tabId,
                  },
                  finalDoc ?? doc,
                );
              } else if (ambiguous > 0) {
                publishOutcome(
                  {
                    cmd: analysis.cmd,
                    summary: unlinkedDimsLinkedText(0, ambiguous, 'en'),
                    summaryForLang: (l) => unlinkedDimsLinkedText(0, ambiguous, l),
                    tone: 'warn',
                    persistent: true,
                    changedIds: res.ambiguousIds,
                    tabId,
                  },
                  finalDoc ?? doc,
                );
              } else {
                setCommandOutcome(null);
              }
            },
          },
        );
      },
    }),
    [uiLang, commitDocChange, appendLogs, publishOutcome, doc],
  );

  const showUnlinkedDimensions = useCallback((finalDoc: CadDocument, undoable: boolean) => {
    const analysis = getLastUnlinkedDimEdit(finalDoc);
    const key = finalDoc.id ?? currentTab.tabId;
    if (!analysis || !shouldShowUnlinkedDimBanner(unlinkedDimNoticeSuppressedRef.current, key)) return false;
    markUnlinkedDimBannerSuppressed(unlinkedDimNoticeSuppressedRef.current, key);
    const tab = tabsRef.current.find(t => t.tabId === currentTab.tabId);
    publishOutcome({
      cmd: analysis.cmd,
      summary: unlinkedDimsBannerText(analysis.dimIds.length, 'en'),
      summaryForLang: l => unlinkedDimsBannerText(analysis.dimIds.length, l),
      tone: 'warn',
      persistent: true,
      changedIds: analysis.dimIds,
      undoDepth: undoable && tab ? (tab.beditSession ?? tab).undoStack.length : undefined,
      extraAction: unlinkedDimLinkAction(analysis, key, currentTab.tabId),
      tabId: currentTab.tabId,
    }, finalDoc);
    return true;
  }, [currentTab.tabId, publishOutcome, unlinkedDimLinkAction]);

  // ROOMTAG closed a narrow door opening to keep the next room out.
  // One click replaces the tag with the combined area across that opening (undoable with Ctrl+Z).
  const roomTagIncludeNeighborAction = useCallback(
    (offer: NonNullable<NonNullable<CommandActionResult['outcome']>['roomTagIncludeNeighbor']>): CommandOutcomeAction => ({
      label: trUi('Include next room', uiLang),
      labelForLang: (lang) => trUi('Include next room', lang),
      tone: 'primary',
      testId: 'outcome-roomtag-include-neighbor-btn',
      onClick: () => {
        let appliedResult: ReturnType<typeof applyRoomTagIncludeNeighbor> = null;
        commitDocChange(
          (d) => {
            appliedResult = applyRoomTagIncludeNeighbor(d, offer);
            return appliedResult ? appliedResult.doc : d;
          },
          true,
          {
            undoLabel: 'Include next room',
            onOutcome: (applied, rejected, finalDoc) => {
              if (!applied || rejected || !appliedResult) return;
              setActiveCommand((cur) => {
                if (cur?.name !== 'ROOMTAG') return cur;
                const next = roomTagStateAfterIncludeNeighbor(cur, appliedResult!.absorbedTags, (finalDoc ?? doc).settings.units);
                return recordRepeatingCommandStep(cur, next);
              });
              appendLogs([appliedResult.logLine]);
              const activeTabNow = tabsRef.current.find((t) => t.tabId === currentTab.tabId);
              const depthNow = activeTabNow
                ? (activeTabNow.beditSession ? activeTabNow.beditSession.undoStack.length : activeTabNow.undoStack.length)
                : undefined;
              publishOutcome(
                {
                  cmd: 'ROOMTAG',
                  summary: appliedResult.summary,
                  tone: 'success',
                  changedIds: appliedResult.changedIds,
                  undoDepth: depthNow,
                },
                finalDoc ?? doc,
              );
            },
          },
        );
      },
    }),
    [uiLang, commitDocChange, appendLogs, publishOutcome, currentTab.tabId, doc],
  );

  // laast-lag-besked-01: everything chosen is on locked layers. One button unlocks those layers in one Undo step; the
  // selection stays, so the same command can run again right away.
  const unlockLayersAction = useCallback(
    (layers: readonly string[]): CommandOutcomeAction => {
      const formatLabel = (lang: AppLanguage) =>
        layers.length === 1
          ? trFmt('Unlock layer "{v0}"', { v0: layers[0] }, lang)
          : trFmt('Unlock {v0} layers', { v0: layers.length }, lang);
      return {
        label: formatLabel(uiLang),
        labelForLang: formatLabel,
        tone: 'primary',
        testId: 'outcome-unlock-layers-btn',
        onClick: () => {
          setCommandOutcome(null);
          commitDocChange((d) => unlockLayers(d, layers), true, {
            undoLabel: 'Layers',
            onOutcome: (applied, rejected) => {
              if (applied && !rejected) appendLogs([unlockedLayersLine(layers)]);
            },
          });
        },
      };
    },
    [commitDocChange, appendLogs, uiLang],
  );

  /** The shared refusal for the Delete key, Ctrl+X and double-click (the commands return it from the engine). */
  const showLockedRefusal = useCallback(
    (cmd: string, split: Pick<LockedSplit, 'locked' | 'layers'>) => {
      const line = lockedRefusalLine(cmd || undefined, split);
      appendLogs([line]);
      publishOutcome({ cmd, summary: line, tone: 'warn', zero: true, persistent: true, extraAction: unlockLayersAction(split.layers) });
    },
    [appendLogs, publishOutcome, unlockLayersAction],
  );
  showLockedRefusalRef.current = showLockedRefusal;

  // Refused-command notices belong to the refused attempt: starting another command or ending the active command
  // clears them so they never linger over the drawing (besked-sluger-01), while committed results with Undo/Move stay.
  // Starting a fresh SMARTDIM or JOIN also clears an earlier banner from the same command so it never lingers over the new run.
  const prevActiveCmdNameRef = useRef<string | undefined>(activeCommand?.name);
  useEffect(() => {
    const prevName = prevActiveCmdNameRef.current;
    const nextName = activeCommand?.name;
    prevActiveCmdNameRef.current = nextName;
    if (prevName === nextName) return;
    setCommandOutcome((prev) => {
      if (!prev) return null;
      if (nextName === 'SMARTDIM' && prev.cmd === 'SMARTDIM') return null;
      if (prevName === undefined && nextName === 'JOIN' && prev.cmd === 'JOIN' && prev.zero) return null;
      // An edit can finish and publish its refusal in the same render.
      if (!nextName && prevName === prev.cmd && prev.persistent &&
          (prev.cmd === 'EXPLODE' || ((prev.cmd === 'JOIN' || prev.cmd === 'PEDIT') && prev.tone === 'warn'))) return prev;
      return outcomeAfterActiveCommandChange(prev, prevName, nextName);
    });
  }, [activeCommand?.name]);

  useEffect(() => {
    if (commandOutcome?.cmd !== 'BOUNDARY' || activeCommand?.name === 'BOUNDARY') return;
    setCommandOutcome(null);
    setUxOverlay((prev) => (prev?.flash ? { ...prev, flash: null } : prev));
  }, [commandOutcome?.cmd, activeCommand?.name]);

  // Open-gap marks (failed HATCH / GRADIENT click, or HATCHLEAKS check) and their warning go away when
  // the owning command ends (HATCH/GRADIENT), or when the user edits / starts a command / switches tabs (HATCHLEAKS).
  const gapFor = uxOverlay?.gapFor;
  useEffect(() => {
    if (!gapFor || !gapMarksStale(gapFor, activeCommand?.name, currentTab.tabId, doc.entities)) return;
    setUxOverlay(withoutGapMarks);
    setCommandOutcome((prev) =>
      prev && (prev.zero || prev.cmd === 'HATCHLEAKS') && prev.cmd === gapFor.command ? null : prev,
    );
  }, [gapFor, activeCommand?.name, currentTab.tabId, doc.entities]);

  // The layer action belongs to the dimension just drawn. Once another edit has
  // replaced it at the top of Undo, don't leave its old move action over the drawing.
  useEffect(() => {
    if (commandOutcome?.dimLayerNotice && commandOutcome.undoDepth !== undefined &&
        commandOutcome.undoDepth !== undoStack.length && (doc.settings.units === 'in' || doc.settings.units === 'ft')) {
      setCommandOutcome(previous => previous === commandOutcome ? null : previous);
    }
  }, [commandOutcome, undoStack.length, doc.settings.units]);

  // Keep the command line responsive on large files. A late reply cannot replace another
  // result, follow a tab switch or reopen a dismissed notice.
  useEffect(() => {
    const audit = commandOutcome?.audit;
    if (!audit || commandOutcome.tabId !== currentTab.tabId) return;
    if (commandOutcome.auditEntities !== doc.entities) {
      setCommandOutcome(null);
      return;
    }
    if (audit.counts || audit.failed) return;
    const controller = new AbortController();
    const { signal } = controller;
    const finish = (result: typeof audit) => {
      if (signal.aborted) return;
      const next = auditOutcome(result);
      setCommandOutcome(prev => prev === commandOutcome ? { ...prev, ...next } : prev);
      appendLogs([next.summary]);
    };
    void dispatchWorkerOrFallback(
      { kind: 'auditPaths', doc, scopeIds: audit.scopeIds },
      () => cutPathCounts(doc, audit.scopeIds),
      { signal, allowFallbackOnError: false },
    ).then(({ result }) => finish({ ...audit, counts: result }), () => finish({ ...audit, failed: true }));
    return () => controller.abort();
  }, [commandOutcome, currentTab.tabId, doc.entities, appendLogs]);

  const audit = commandOutcome?.audit;
  const auditWithCleanup = commandOutcome && audit?.counts && (audit.counts.doubles || audit.counts.gaps)
    && commandOutcome.tabId === currentTab.tabId && commandOutcome.auditEntities === doc.entities
    // A parked studio would resume its existing batch, possibly on a different drawing.
    && !aiLaserParked && !activeCommand && !doc.activeTraceId && isCommandVisibleInUi('AILASER', showPreviewFeatures)
    ? {
        ...commandOutcome,
        extraAction: {
          label: trUi('Clean up in Laser Studio…', uiLang),
          testId: 'audit-cleanup',
          tone: 'primary' as const,
          onClick: () => {
            setCommandOutcome(null);
            setSelectedIds(new Set(audit.scopeIds ?? []));
            setAiLaserLoadDrawing(true);
            openModal('aiToLaser');
          },
        },
      } : commandOutcome;

  // Clear stale outcome banners & transient flashes when switching tabs
  useEffect(() => {
    setCommandOutcome((prev) => (prev && prev.tabId && prev.tabId !== currentTab.tabId ? null : prev));
    setUxOverlay((prev) => (prev?.flash ? { ...prev, flash: null } : prev));
  }, [currentTab.tabId]);

  // nybegynder-emne-01: the part just drawn is larger than the view (or mostly outside it), e.g. RECTANG 600,200 at
  // 200 % zoom. The result bar offers »Show whole object«; the view itself never moves while the user works. Only the
  // first few times (wholePartHint.ts), and only in the single model view, where the canvas maps 1:1 to the drawing.
  const offerWholePart = useCallback((before: CadDocument, after: CadDocument, cmd: string) => {
    if (after.activeSpace !== 'model' || (after.tiledVports && after.tiledVports !== 'single')) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const part = newPartBounds(before.entities, after.entities, (e) => entityBBoxForReveal(e, after));
    if (!part) return;
    const cam = after.camera;
    const halfW = (canvas.clientWidth || canvas.width) / 2 / cam.zoom;
    const halfH = (canvas.clientHeight || canvas.height) / 2 / cam.zoom;
    const view: PartBox = { minX: cam.x - halfW, minY: cam.y - halfH, maxX: cam.x + halfW, maxY: cam.y + halfH };
    if (!partNeedsWholeView(part, view) || !takeWholePartHint()) return;
    const tabId = currentTab.tabId;
    const { bounds, newOnly } = wholePartTarget(part, documentBBox(after), canvas.clientWidth, canvas.clientHeight);
    const label = (lang: AppLanguage) => newOnly ? trUi('Show new object', lang) : trUi('Show whole object', lang);
    publishOutcome({
      cmd,
      summary: trUi('Only part of the new object is in view.', uiLang),
      tone: 'info',
      tabId,
      extraAction: {
        label: label(uiLang),
        labelForLang: label,
        tone: 'primary',
        testId: 'outcome-show-whole-part-btn',
        onClick: () => {
          setCommandOutcome(null);
          if (currentTabIdRef.current !== tabId) return;
          const span = Math.max(bounds.maxX - bounds.minX, bounds.maxY - bounds.minY);
          const win = fitWindowInCurrentCanvas(boundsToPaddedWindow(bounds, span * 0.1 || 20));
          handleZoomWindow(win[0], win[1]);
        },
      },
    }, after);
  }, [currentTab.tabId, uiLang, publishOutcome, handleZoomWindow]);

  // Rebuild the action against the current drawing so intervening hatches and settings are respected.
  const hatchGapAction = useCallback((hatchOffer: HatchGapRepairOffer): CommandOutcomeAction | undefined => {
    if (!hatchOffer.canAutoBridge || hatchOffer.suggestedTol == null) return undefined;
    const tol = hatchOffer.suggestedTol;
    const unit = doc.settings.units || 'mm';
    const tolStr = formatGapNumber(tol, unit);

    return {
      label: hatchOffer.command === 'HATCH'
        ? `${trUi('Close gap and hatch', uiLang)} (${formatGapDistance(hatchOffer.measuredGap ?? tol, unit)})`
        : trFmt("Close gap (tol. {v0} {v1}) & {v2}", { v0: tolStr, v1: unit, v2: trBi("fill gradient", "fyld gradient", uiLang) }, uiLang),
      tone: 'primary' as const,
      testId: 'outcome-hatch-bridge-btn',
      onClick: () => {
        const built = buildOneShotGapFill(doc, {
          command: hatchOffer.command,
          point: hatchOffer.point,
          gapTolerance: tol,
          gaps: hatchOffer.gaps,
          customPatternName: hatchOffer.command === 'HATCH' ? activeCommandRef.current?.pendingText : hatchOffer.customPatternName,
          gradientStyle: hatchOffer.gradientStyle,
        });
        if (!built) {
          appendLogs([`${hatchOffer.command}: Could not bridge gap — close the outline manually.`]);
          return;
        }
        const ent = built.entity;
        const closingIds = built.closingEntities.map((c) => c.id);
        commitDocChange(
          (d) => {
            const withClosers =
              built.closingEntities.length > 0
                ? { ...d, entities: [...d.entities, ...built.closingEntities] }
                : d;
            return { ...withClosers, entities: insertFillInDrawOrder(withClosers, ent) };
          },
          true,
          {
            undoLabel: `${hatchOffer.command === 'GRADIENT' ? 'Gradient' : 'Hatch'} (bridged ${tolStr} ${unit} gap)`,
            onOutcome: (applied, rejected, finalDoc) => {
              if (!applied || rejected) return;
              if (hatchOffer.command === 'HATCH') {
                setActiveCommand((cur) => cur?.pendingHatchGap === hatchOffer
                  ? recordRepeatingCommandStep(cur, ent.id) : cur);
              }
              setUxOverlay(null);
              const denseGapNote =
                ent.type === 'hatch' && !ent.customPatternName
                  ? (() => {
                      const d = analyzeHatchDensity(ent.loops, ent.pattern, ent.angle, ent.scale);
                      return d.isThinned
                        ? historyLine(
                            'HATCH: Scale {scale} is too dense for this area — shown thinned. Scale {suggested} fits this area.',
                            { scale: formatHatchScale(ent.scale), suggested: formatHatchScale(d.suggestedScale) },
                          )
                        : null;
                    })()
                  : null;
              appendLogs([
                `${hatchOffer.command}: Filled area using one-shot ${tolStr} ${unit} gap tolerance (permanent HPGAPTOL unchanged).`,
                ...(denseGapNote ? [denseGapNote] : []),
              ]);
              publishOutcome(
                {
                  cmd: hatchOffer.command,
                  summary: denseGapNote ? denseGapNote.replace(/^HATCH:\s*/, '') :
                    trFmt("Filled with one-shot {v0} {v1} gap bridge (default tolerance unchanged).", { v0: tolStr, v1: unit }, uiLang),
                  tone: denseGapNote ? 'info' : 'success',
                  changedIds: [...closingIds, ent.id],
                },
                finalDoc ?? doc,
              );
            },
          },
        );
      },
    };
  }, [doc, uiLang, appendLogs, commitDocChange, publishOutcome]);

  const saveReviewPage = useCallback((selected?: ReadonlySet<CadEntity>) => {
    // In the app language; a visible notice says where the file is and that nothing left this computer.
    const html = exportShareableRedlineHtml(doc, doc.name, uiLang, selected);
    const fileName = `${doc.name}_review.html`;
    void downloadBlobWithUsage(new Blob([html], { type: 'text/html' }), fileName, 'html').then((saved) => {
      if (!saved.saved) return;
      const shown = saved.path?.split(/[\\/]/).pop() || fileName;
      setFileNotice(trFmt('"{v0}" is saved on this computer only. Nothing has been sent or uploaded. Send the file to the person who should review the drawing.', { v0: shown }, uiLang));
      appendLogs([
        `SHAREVIEWER: Saved "${shown}" on this computer (nothing is uploaded).`,
        'SHAREVIEWER: Send the file to your client. They open it in any browser, draw or add notes, click "Save my comments" and send the .json file back — then use Import Markups (IMPORTREDLINES).',
      ]);
    });
  }, [doc, uiLang, downloadBlobWithUsage, appendLogs]);

  const applyActionResult = useCallback(
    (
      res: CommandActionResult,
      preserveActiveCommand = false,
      suppressResume = false,
      onAccepted?: () => void,
    ) => {
      // Keep Search patterns available for a normal preselected hatch, without a command warning.
      if (res.hatchPatternTarget && !res.outcome) {
        const { id, pattern } = res.hatchPatternTarget;
        res = { ...res, outcome: { cmd: 'HATCH', summary: pattern, changedIds: [id] } };
      }
      const resume = (activeCommandRef.current?.name === 'DOGBONE' || !activeCommandRef.current) && res.nextState === null && res.selection
        ? dogboneReturn.current : null;
      const resumeStudio = () => {
        if (!resume || currentTabIdRef.current !== resume.tab) return;
        setSelectedIds(new Set([...resume.ids].map(id => res.joinedIds?.get(id) ?? id)));
        setCamResume(resume.scope);
        setDialog(current => current ?? 'camStudio');
      };
      const saveImportChoice = () => {
        if (res.pure2DImports !== undefined && !writePure2DImports(res.pure2DImports)) {
          appendLogs([tUi('pure2d.sessionOnly', editLangRef.current)]);
        }
      };
      const hasUndoRedo = res.undoRedo === 'undo' || res.undoRedo === 'redo';
      if (res.undoRedo === 'undo' && res.nextState !== null) {
        runInCommandUndo(res, (outcome) => {
          if (outcome === 'ok') onAccepted?.();
        });
        return { blockedByTrace: false };
      }
      if (res.undoRedo === 'undo') {
        handleUndo(true, (outcome) => {
          if (outcome === 'ok') onAccepted?.();
        });
      } else if (res.undoRedo === 'redo') {
        handleRedo((outcome) => {
          if (outcome === 'ok') onAccepted?.();
        });
      }

      if (doc.isoLinks?.length && res.logs?.includes(isoLinkText('partialOutline'))) {
        setFileNotice(commandHistoryLine(isoLinkText('partialOutline'), editLangRef.current));
      }
      let blockedByTrace = false;
      if (res.docPatch && res.pushUndo && doc.activeTraceId && !currentTab.beditSession) {
        const previewDoc = res.docPatch(doc);
        if (routeAndProtectActiveTrace(doc, previewDoc).blockedBaseEdit) {
          blockedByTrace = true;
          clearCliHint();
          clearRibbonHighlight();
          appendLogs(['TRACE mode active: base drawing is protected (read-only). Exit Trace to edit base geometry.']);
        }
      }

      if (!blockedByTrace && res.erasedEntities && res.erasedEntities.length > 0 && !doc.activeTraceId) {
        mutateTab((tab) => withEraseBuffer(tab, nextEraseBuffer(doc, (tab.beditSession ?? tab).lastErased, res)));
      }

      const buildJoinGapActions = (
        offer: JoinGapRepairOffer,
        gapPoints: readonly Point2D[] | undefined,
        activeDoc: CadDocument = doc,
      ): CommandOutcomeAction[] => {
        const unit = offer.unit || activeDoc.settings.units || 'mm';
        if (offer.kind === 'pickMore') {
          return [
            {
              label: trUi('Select objects', uiLang),
              tone: 'primary' as const,
              testId: 'outcome-join-pick-btn',
              onClick: () => {
                setCommandOutcome(null);
                setUxOverlay(withoutGapMarks);
                setSelectedIds(new Set());
                setActiveCommand(startCommand('JOIN', activeDoc, new Set()).nextState);
              },
            },
          ];
        }
        if (gapPoints && gapPoints.length > 0) {
          const gapStr = formatJoinGapValue(offer.measuredGap, unit);
          const gapLabel = `${trUi('Gap', uiLang)} ${gapStr} ${unit}`;
          setUxOverlay({
            gapFor: { command: 'JOIN', tabId: currentTab.tabId, whenIdle: true },
            markers: gapPoints.slice(0, 2).map((p, idx) => ({
              point: p,
              kind: 'gap' as const,
              label: idx === 0 ? gapLabel : undefined,
            })),
            activeIndex: 0,
          });
        }
        if (offer.kind === 'closePolyline' && offer.suggestedTol != null && offer.polylineId) {
          const tol = offer.suggestedTol;
          const gapStr = formatJoinGapValue(offer.measuredGap, unit);
          const targetId = offer.polylineId;
          return [
            {
              label: trFmt('Close {v0} {v1} gap', { v0: gapStr, v1: unit }, uiLang),
              tone: 'primary' as const,
              testId: 'outcome-join-gap-btn',
              onClick: () => {
                if (activeDoc.constraints?.some(c => c.kind === 'fix' && c.entityIds.includes(targetId))) {
                  appendLogs([editConflict.lock]);
                  publishOutcome({ cmd: 'JOIN', summary: editConflict.lock, tone: 'warn', persistent: true }, activeDoc);
                  return;
                }
                let closedPolyId: string | null = null;
                commitDocChange(
                  (d) => {
                    const idx = d.entities.findIndex((e) => e.id === targetId);
                    if (idx < 0) return d;
                    const target = d.entities[idx];
                    if (target.type !== 'polyline' || target.closed) return d;
                    const updated = closePolylineGap(target, tol);
                    if (!updated) return d;
                    closedPolyId = updated.id;
                    const nextEntities = d.entities.slice();
                    nextEntities[idx] = updated;
                    const pruned = pruneOrphanedConstraints({ ...d, entities: nextEntities });
                    return rebindAssociativeRefsAfterClosePolyline(pruned, target, updated);
                  },
                  true,
                  {
                    undoLabel: `Close gap (${gapStr} ${unit})`,
                    onOutcome: (applied, rejected, finalDoc) => {
                      if (!applied || rejected) return;
                      setUxOverlay(withoutGapMarks);
                      if (!closedPolyId) return;
                      setSelectedIds(new Set([closedPolyId]));
                      const summary = `Closed 1 polyline (${gapStr} ${unit} gap).`;
                      appendLogs([`JOIN: ${summary}`]);
                      const latestTab = tabsRef.current.find((t) => t.tabId === currentTab.tabId);
                      const depthNow = latestTab
                        ? latestTab.beditSession
                          ? latestTab.beditSession.undoStack.length
                          : latestTab.undoStack.length
                        : undefined;
                      publishOutcome(
                        {
                          cmd: 'JOIN',
                          summary,
                          tone: 'success',
                          scopeLabel: 'Selection',
                          changedIds: [closedPolyId],
                          undoDepth: depthNow,
                        },
                        finalDoc ?? activeDoc,
                      );
                    },
                  },
                );
              },
            },
            {
              label: trUi('Select more objects', uiLang),
              tone: 'default' as const,
              testId: 'outcome-join-pick-btn',
              onClick: () => {
                setCommandOutcome(null);
                setUxOverlay(withoutGapMarks);
                const keepIds = offer.entityIds.length > 0 ? offer.entityIds : [targetId];
                setSelectedIds(new Set(keepIds));
                setActiveCommand({
                  name: 'JOIN',
                  step: -1,
                  mode: 'SELECT',
                  prompt: 'JOIN Select at least 2 connected lines, arcs, or open polylines (Enter when done):',
                  options: [{ label: 'Done', keyword: 'DONE' }],
                  points: [],
                  entityIds: keepIds,
                });
              },
            },
          ];
        }
        if (offer.suggestedTol != null) {
          const tol = offer.suggestedTol;
          const tolStr = formatJoinGapValue(tol, unit);
          return [
            {
              label: trFmt('Join with {v0} {v1} gap', { v0: tolStr, v1: unit }, uiLang),
              tone: 'primary' as const,
              testId: 'outcome-join-gap-btn',
              onClick: () => {
                const idSet = new Set(offer.entityIds);
                let joinedCount = 0;
                let closedCount = 0;
                let openCount = 0;
                let consumedCount = 0;
                let unjoinedCount = 0;
                let joinedIds: string[] = [];
                let remainingGap: ReturnType<typeof measureNearestOpenGap> = null;
                let remainingSelfGap: ReturnType<typeof measureSelfCloseGap> = null;
                let remainingIds: string[] = [];
                let conflict = '';
                commitDocChange(
                  (d) => {
                    const live = d.entities.filter((e) => idSet.has(e.id) && isJoinableEntity(e));
                    const paths = new Map();
                    const { joined, consumedIds, consumedIdsByChain } = joinEntities(live, tol * (1 + 1e-6), false, paths);
                    if (joined.length === 0) return d;
                    joinedCount = joined.length;
                    closedCount = joined.filter((e) => e.closed).length;
                    openCount = joinedCount - closedCount;
                    consumedCount = consumedIds.size;
                    joinedIds = joined.map((e) => e.id);
                    const unjoined = live.filter((e) => !consumedIds.has(e.id));
                    unjoinedCount = unjoined.length;
                    if (unjoined.length > 0) {
                      const pool = [...joined, ...unjoined];
                      remainingGap = measureNearestOpenGap(pool, tol);
                      remainingIds = pool.map((e) => e.id);
                    }
                    remainingSelfGap = measureSelfCloseGap(joined, 1e-3);
                    const next = transferJoinedEdges(d, {
                      ...d, entities: [...d.entities.filter(e => !consumedIds.has(e.id)), ...joined],
                    }, joined, paths, consumedIdsByChain);
                    if (typeof next !== 'string') return next;
                    conflict = next;
                    return d;
                  },
                  true,
                  {
                    undoLabel: `Join (tol. ${tolStr} ${unit})`,
                    onOutcome: (applied, rejected, finalDoc) => {
                      if (conflict) {
                        appendLogs([conflict]);
                        publishOutcome({ cmd: 'JOIN', summary: conflict, tone: 'warn', persistent: true }, activeDoc);
                        return;
                      }
                      if (!applied || rejected) return;
                      if (joinedCount === 0) {
                        setUxOverlay(withoutGapMarks);
                        appendLogs(['JOIN: No touching endpoints found among selected objects.']);
                        return;
                      }
                      setSelectedIds(new Set(joinedIds));
                      const shapeDesc =
                        openCount === 0
                          ? `${joinedCount} ${joinedCount === 1 ? 'closed polyline' : 'closed polylines'}`
                          : closedCount === 0
                            ? `${joinedCount} ${joinedCount === 1 ? 'open polyline' : 'open polylines'}`
                            : `${joinedCount} polylines (${closedCount} closed, ${openCount} open)`;
                      const baseJoined = `Joined ${consumedCount} objects into ${shapeDesc} using ${tolStr} ${unit} gap tolerance`;
                      let summary: string;
                      let nextActions: CommandOutcomeAction[] | undefined;
                      let nextGapPoints: Point2D[] | undefined;
                      const remainingSelfTol = remainingSelfGap
                        ? suggestJoinGapTolerance(remainingSelfGap.minGap, unit)
                        : null;
                      const useSelf = Boolean(
                        remainingSelfGap &&
                          remainingSelfTol != null &&
                          (!remainingGap || remainingSelfGap.minGap < remainingGap.minGap),
                      );
                      if (useSelf && remainingSelfGap && remainingSelfTol != null) {
                        const selfGapStr = formatJoinGapValue(remainingSelfGap.minGap, unit);
                        const parts = [`${selfGapStr} ${unit} gap prevents closing`];
                        if (unjoinedCount > 0) parts.push(`${unjoinedCount} not joined`);
                        summary = `${baseJoined} (${parts.join('; ')}).`;
                        appendLogs([`JOIN: ${summary}`]);
                        nextGapPoints = remainingSelfGap.points;
                        const nextOffer: JoinGapRepairOffer = {
                          kind: 'closePolyline',
                          entityIds: [remainingSelfGap.entityId],
                          polylineId: remainingSelfGap.entityId,
                          measuredGap: remainingSelfGap.minGap,
                          suggestedTol: remainingSelfTol,
                          unit,
                        };
                        nextActions = buildJoinGapActions(nextOffer, remainingSelfGap.points, finalDoc ?? activeDoc);
                      } else if (unjoinedCount > 0 && remainingGap) {
                        const remGapStr = formatJoinGapValue(remainingGap.minGap, unit);
                        summary = `${baseJoined} (${unjoinedCount} not joined; next gap: ${remGapStr} ${unit}).`;
                        appendLogs([`JOIN: ${summary}`]);
                        nextGapPoints = remainingGap.points;
                        const nextOffer: JoinGapRepairOffer = {
                          kind: 'join',
                          entityIds: remainingIds,
                          measuredGap: remainingGap.minGap,
                          suggestedTol: suggestJoinGapTolerance(remainingGap.minGap, unit),
                          unit,
                        };
                        nextActions = buildJoinGapActions(nextOffer, remainingGap.points, finalDoc ?? activeDoc);
                      } else if (unjoinedCount > 0) {
                        setUxOverlay(withoutGapMarks);
                        summary = `${baseJoined} (${unjoinedCount} not joined).`;
                        appendLogs([`JOIN: ${summary}`]);
                      } else {
                        setUxOverlay(withoutGapMarks);
                        summary = `${baseJoined}.`;
                        appendLogs([`JOIN: ${summary}`]);
                      }
                      const latestTab = tabsRef.current.find((t) => t.tabId === currentTab.tabId);
                      const depthNow = latestTab
                        ? latestTab.beditSession
                          ? latestTab.beditSession.undoStack.length
                          : latestTab.undoStack.length
                        : undefined;
                      publishOutcome(
                        {
                          cmd: 'JOIN',
                          summary,
                          tone: 'success',
                          scopeLabel: 'Selection',
                          changedIds: joinedIds,
                          gapPoints: nextGapPoints,
                          undoDepth: depthNow,
                          persistent: Boolean(nextActions && nextActions.length > 0),
                          extraActions: nextActions,
                        },
                        finalDoc ?? activeDoc,
                      );
                    },
                  },
                );
              },
            },
          ];
        }
        if (isFeatureEnabled('dxf_laser_cleanup', showPreviewFeatures)) {
          return [
            {
              label: trUi('Open Laser Clean', uiLang),
              tone: 'default' as const,
              testId: 'outcome-open-laserclean-btn',
              onClick: () => {
                setCommandOutcome(null);
                setUxOverlay(withoutGapMarks);
                runCommandByNameRef.current?.('LASERCLEAN', false);
              },
            },
          ];
        }
        return [];
      };

      const windowZoom = typeof res.zoomAction === 'object' && 'window' in res.zoomAction ? res.zoomAction : undefined;
      if (!blockedByTrace && res.docPatch) {
        const placementView: PlacementView | undefined = windowZoom?.restoreViewOnUndo ? {} : undefined;
        const pendingLogs = res.logs;
        const pendingSelection = res.selection;
        const restoredPrevCmd = clearCommandPointModifier(activeCommandRef.current);
        const engravePark = restoredPrevCmd?.name === ENGRAVE_PLACE_COMMAND && res.nextState === null
          ? engraveParkRef.current : null;
        if (engravePark) engravePark.pendingCommit = true;
        const isCopyCommit = restoredPrevCmd?.name === 'COPY' && !!res.pushUndo;
        let copySession = isCopyCommit ? copyUndoSessionRef.current : null;
        if (isCopyCommit) {
          const isBedit = Boolean(currentTab.beditSession);
          if (!copySession || copySession.tabId !== currentTab.tabId || copySession.bedit !== isBedit) {
            copySession = { tabId: currentTab.tabId, bedit: isBedit, snapshots: [], redoSnapshots: [] };
            copyUndoSessionRef.current = copySession;
          }
        }
        const activeCopySession = copySession;
        commitDocChange(res.docPatch, !!res.pushUndo, {
          placementView,
          ...(res.preSolved ? { skipConstraintSolve: true } : {}),
          allowBlockFieldRemoval: Boolean(res.erasedEntities?.length),
          undoLabel: res.undoLabel,
          ...(activeCopySession
            ? {
                onUndoSnapshot: (snap) => {
                  if (!activeCopySession.snapshots.includes(snap)) activeCopySession.snapshots.push(snap);
                  activeCopySession.redoSnapshots.length = 0;
                },
              }
            : {}),
          ...(res.amendsLastStep ? { amendsLastStep: true } : {}),
          onOutcome: (applied, rejected, finalDoc) => {
            if (applied && !rejected) saveImportChoice();
            if (engravePark && engraveParkRef.current === engravePark) {
              engraveParkRef.current = null;
              setEngraveParked(false);
              if (applied && !rejected) {
                recordUsageWorkflowDone('engrave');
              }
              if (applied && !rejected && engravePark.single) setEngraveTabId(null);
              else setDialog((current) => current ?? 'engrave');
            }
            if (
              applied &&
              !rejected &&
              pendingWorkflowDoneRef.current &&
              restoredPrevCmd?.name === pendingWorkflowDoneRef.current.cmdName
            ) {
              const completedWorkflow = pendingWorkflowDoneRef.current.workflowId;
              pendingWorkflowDoneRef.current = null;
              recordUsageWorkflowDone(completedWorkflow);
            } else if ((!applied || rejected) && !preserveActiveCommand && res.nextState === null) {
              pendingWorkflowDoneRef.current = null;
            }
            if (rejected || (!applied && res.pushUndo)) {
              if (rejected) {
                clearCliHint();
                clearRibbonHighlight();
              }
              // Keep active command state unchanged when a chained edit (e.g. LINE segment or repeating command)
              // is rejected or produces no change, so a subsequent Undo cannot pop an unrelated history step!
              if (!preserveActiveCommand && res.nextState !== null) {
                setActiveCommand((cur) => (cur === res.nextState ? restoredPrevCmd : cur));
              }
              if (rejected) return;
            }
            if (applied && !preserveActiveCommand && res.nextState !== null && finalDoc) {
              const synced = syncCommandStateWithDoc(res.nextState, finalDoc);
              if (synced !== res.nextState) {
                setActiveCommand((cur) => (cur === res.nextState ? synced : cur));
              }
            }
            if (pendingSelection) setSelectedIds(pendingSelection);
            // The file on the cursor is only a preview. Calibrate the new id assigned by the accepted placement.
            if (applied && !rejected && isUnderlayPlacement(restoredPrevCmd) && pendingSelection?.size === 1 && finalDoc &&
                currentTab.tabId === currentTabIdRef.current) {
              const template = restoredPrevCmd.underlay.queue[0];
              const placed = finalDoc.entities.find((e) => pendingSelection.has(e.id));
              if (placed?.type === 'image' || placed?.type === 'pdfunderlay') {
                const paperSize = placed.type === 'pdfunderlay' && template.type === 'pdfunderlay' &&
                  Math.abs(placed.scale - template.scale) <= 1e-9 * template.scale;
                const notice = placed.type === 'image'
                  ? trFmt('Placed the picture {file}. To give it its true size, click Calibrate Scale and pick two points whose distance you know.', { file: placed.name }, uiLang)
                  : paperSize
                    ? trFmt('Attached {file} as an underlay at paper size (1:1). To give it its true size, click Calibrate Scale and pick two points whose distance you know.', { file: placed.fileName }, uiLang)
                    : trFmt('Attached {file} as an underlay. To give it its true size, click Calibrate Scale and pick two points whose distance you know.', { file: placed.fileName }, uiLang);
                calibrateNoticeRef.current = { notice, tabId: currentTab.tabId, ids: [placed.id] };
                setFileNotice(notice);
                if (paperSize) appendLogs(['PDFATTACH: The underlay is at paper size (1:1). Calibrate Scale (CALIBRATE) gives it its true size from a known distance.']);
              }
            }
            if (applied && !rejected) resumeStudio();
            if (pendingLogs) appendLogs(pendingLogs);
            const dimLayerShown = (() => {
              const o = res.outcome;
              if (!applied || rejected || !o?.dimLayerMove) return true;
              const tabSet = dimLayerOutcomesShownRef.current.get(currentTab.tabId) ?? new Set<string>();
              dimLayerOutcomesShownRef.current.set(currentTab.tabId, tabSet);
              return shouldShowDimLayerOutcome(tabSet, doc.currentLayer, {
                cmd: o.cmd, summary: o.summary, tone: o.tone === 'warn' ? 'warn' : 'info', dimLayerMove: o.dimLayerMove,
              }, commandOutcome?.dimLayerNotice);
            })();
            if (applied && !rejected && res.outcome && dimLayerShown) {
              const activeTabNow = tabsRef.current.find((t) => t.tabId === currentTab.tabId);
              const depthNow = activeTabNow
                ? (activeTabNow.beditSession ? activeTabNow.beditSession.undoStack.length : activeTabNow.undoStack.length)
                : undefined;
              const joinExtraActions = res.outcome.joinGapRepair
                ? buildJoinGapActions(res.outcome.joinGapRepair, res.outcome.gapPoints, finalDoc ?? doc)
                : undefined;
              publishOutcome(
                {
                  cmd: res.outcome.cmd,
                  audit: res.outcome.audit,
                  summary: res.outcome.summary,
                  tone: res.outcome.tone ?? 'success',
                  scopeLabel: res.outcome.scope === 'selection' ? 'Selection' : res.outcome.scope === 'drawing' ? 'Whole drawing' : undefined,
                  zero: res.outcome.zero,
                  persistent: res.outcome.persistent || Boolean(joinExtraActions && joinExtraActions.length > 0),
                  removedEntities: res.outcome.removedEntities,
                  changedIds: res.outcome.changedIds,
                  gapPoints: res.outcome.gapPoints,
                  details: res.outcome.details,
                  undoDepth: res.pushUndo ? depthNow : undefined,
                  ...(res.outcome.cmd === 'HATCH' && res.outcome.changedIds?.length === 1
                    ? { extraAction: {
                        label: trUi('Search patterns', uiLang), tone: 'primary' as const, testId: 'outcome-hatch-pattern',
                        onClick: () => {
                          const id = res.outcome!.changedIds![0];
                          setCommandOutcome(null);
                          setSelectedIds(new Set([id]));
                          openPropsPanel();
                        },
                      } }
                    : {}),
                  ...(res.outcome.dimLayerMove && finalDoc
                    ? ((ids) => ({ dimLayerNotice: true, changedIds: res.outcome!.changedIds ?? ids, extraAction: dimLayerMoveAction(res.outcome!.cmd, ids) }))(
                        newDimensionIdsOnLayer(doc, finalDoc, res.outcome.dimLayerMove.layer))
                    : {}),
                  ...(joinExtraActions && joinExtraActions.length > 0 ? { extraActions: joinExtraActions } : {}),
                  ...(res.outcome.roomTagIncludeNeighbor
                    ? { extraAction: roomTagIncludeNeighborAction(res.outcome.roomTagIncludeNeighbor) }
                    : {}),
                },
                finalDoc ?? doc,
              );
            } else if (applied && !rejected && !res.outcome) {
              if (restoredPrevCmd?.pendingHatchGap && !res.nextState?.pendingHatchGap) {
                setUxOverlay(withoutGapMarks);
              }
              const unlinkedEdit = finalDoc ? getLastUnlinkedDimEdit(finalDoc) : undefined;
              if (!finalDoc || !showUnlinkedDimensions(finalDoc, !!res.pushUndo)) {
                setCommandOutcome((prev) =>
                  (prev?.cmd === 'ROOMTAG' && restoredPrevCmd?.name === 'ROOMTAG') || prev?.extraAction?.testId === 'outcome-link-dims-btn'
                    ? null
                    : outcomeAfterCommandSuccess(prev, restoredPrevCmd?.name),
                );
                if (!unlinkedEdit && finalDoc && !res.zoomAction) offerWholePart(doc, finalDoc, restoredPrevCmd?.name ?? res.nextState?.name ?? '');
              }
            }
            if (applied && placementView && windowZoom) {
              handleZoomWindow(...windowZoom.window, { onFrame: (camera) => { placementView.camera = camera; } });
            }
            if (applied && !rejected) onAccepted?.();
          },
        });
      } else {
        if (!preserveActiveCommand && res.nextState === null && (suppressResume || suspendedStack.length === 0)) {
          pendingWorkflowDoneRef.current = null;
        }
        if (!blockedByTrace && res.selection) {
          setSelectedIds(res.selection);
          resumeStudio();
        }
        if (!blockedByTrace) saveImportChoice();
        if (!blockedByTrace && res.logs) {
          appendLogs(res.logs);
        }
        if (!blockedByTrace && res.outcome) {
          const hatchOffer = res.outcome.hatchGapRepair;
          let leaksNextAction: CommandOutcomeAction | undefined;
          if (res.outcome.cmd === 'HATCHLEAKS') {
            const foundGaps = res.outcome.boundaryGaps ?? [];
            if (foundGaps.length > 0) {
              const unit = doc.settings.units || 'mm';
              const gapWord = trUi('Gap', uiLang);
              setUxOverlay({
                gapFor: {
                  command: 'HATCHLEAKS',
                  tabId: currentTab.tabId,
                  persistWhileIdle: true,
                  entitiesRef: doc.entities,
                },
                markers: foundGaps.map((g) => ({
                  point: g.point,
                  span: [g.p1, g.p2] as const,
                  kind: 'gap' as const,
                  label: `${gapWord} ${formatGapDistance(g.size, unit)}`,
                })),
                activeIndex: 0,
              });
              let stepIdx = -1;
              const zoomToGap = (idx: number) => {
                const g = foundGaps[idx];
                if (!g) return;
                setUxOverlay((prev) => (prev ? { ...prev, activeIndex: idx } : prev));
                const half = Math.max(g.size * 12, maxLeakGapForUnits(unit) * 0.4);
                const win = fitWindowInCurrentCanvas([
                  { x: g.point.x - half, y: g.point.y - half },
                  { x: g.point.x + half, y: g.point.y + half },
                ]);
                handleZoomWindow(win[0], win[1]);
              };
              const nextBtnLabel = (displayIdx: number) =>
                foundGaps.length > 1
                  ? trFmt('Next gap ({v0}/{v1})', { v0: displayIdx + 1, v1: foundGaps.length }, uiLang)
                  : trUi('Zoom to gap', uiLang);
              const stepNextGap = () => {
                stepIdx = (stepIdx + 1) % foundGaps.length;
                zoomToGap(stepIdx);
                const nextDisplay = (stepIdx + 1) % foundGaps.length;
                setCommandOutcome((prev) =>
                  prev && prev.cmd === 'HATCHLEAKS' && prev.extraAction
                    ? { ...prev, extraAction: { ...prev.extraAction, label: nextBtnLabel(nextDisplay) } }
                    : prev,
                );
              };
              leaksNextAction = {
                label: nextBtnLabel(0),
                tone: 'primary',
                testId: 'outcome-next-gap-btn',
                onClick: stepNextGap,
              };
            } else {
              setUxOverlay(withoutGapMarks);
            }
          } else if (hatchOffer && ((hatchOffer.gaps && hatchOffer.gaps.length > 0) || (res.outcome.gapPoints && res.outcome.gapPoints.length > 0))) {
            const unit = doc.settings.units || 'mm';
            const gapWord = trUi('Gap', uiLang);
            const roomGaps = hatchOffer.gaps ?? [];
            if (roomGaps.length > 0) {
              setUxOverlay({
                gapFor: { command: hatchOffer.command, tabId: currentTab.tabId },
                markers: roomGaps.slice(0, 24).map((g) => ({
                  point: g.point,
                  span: [g.p1, g.p2] as const,
                  kind: 'gap' as const,
                  label: `${gapWord} ${formatGapDistance(g.size, unit)}`,
                })),
                activeIndex: 0,
              });
            } else {
              const gapLabel =
                hatchOffer.measuredGap != null
                  ? `${gapWord} ~${formatGapDistance(hatchOffer.measuredGap, unit)}`
                  : gapWord;
              setUxOverlay({
                gapFor: { command: hatchOffer.command, tabId: currentTab.tabId },
                markers: (res.outcome.gapPoints ?? []).slice(0, 12).map((p, idx) => ({
                  point: p,
                  kind: 'gap' as const,
                  label: idx === 0 ? gapLabel : undefined,
                })),
                activeIndex: 0,
              });
            }
          } else if (res.outcome.cmd === 'HATCH' || res.outcome.cmd === 'GRADIENT') {
            // A later click of the same command (filled, or another message): the old gap marks are stale.
            setUxOverlay(withoutGapMarks);
          }
          const hatchExtraAction = hatchOffer?.command === 'GRADIENT' ? hatchGapAction(hatchOffer) : undefined;

          const joinOffer = res.outcome.joinGapRepair;
          const joinExtraActions = joinOffer ? buildJoinGapActions(joinOffer, res.outcome.gapPoints) : undefined;

          const smartDimExtraActions: CommandOutcomeAction[] | undefined = (() => {
            const act = res.outcome?.smartDimAction;
            if (!act) return undefined;
            if (act === 'switchToModel') {
              return [
                {
                  label: trUi('Switch to Model', uiLang),
                  tone: 'primary' as const,
                  testId: 'outcome-smartdim-model-btn',
                  onClick: () => {
                    setCommandOutcome(null);
                    setSelectedIds(new Set());
                    commitDocChange((d) => ({ ...d, activeSpace: 'model' }), false);
                    appendLogs(['MSPACE: Switched to Model Space.']);
                  },
                },
              ];
            }
            const pickBtn: CommandOutcomeAction = {
              label: trUi('Pick another part', uiLang),
              tone: 'primary' as const,
              testId: 'outcome-smartdim-pick-btn',
              onClick: () => {
                setCommandOutcome(null);
                setSelectedIds(new Set());
                setActiveCommand(startSmartDimPick().nextState);
              },
            };
            if (act === 'alreadyDimensioned') {
              const stack = currentTab.beditSession ? currentTab.beditSession.undoStack : currentTab.undoStack;
              const topUndo = stack.length > 0 ? stack[stack.length - 1] : undefined;
              const topIsSmartDim = undoStepName(topUndo) === 'Smart Dimension';
              if (topIsSmartDim) {
                return [
                  {
                    label: trUi('Undo Smart Dimension', uiLang),
                    tone: 'primary' as const,
                    testId: 'outcome-smartdim-undo-btn',
                    onClick: () => {
                      handleUndo(false);
                      setCommandOutcome(null);
                    },
                  },
                  { ...pickBtn, tone: 'default' as const },
                ];
              }
              return [pickBtn];
            }
            return [pickBtn];
          })();

          publishOutcome(
            {
              cmd: res.outcome.cmd,
              audit: res.outcome.audit,
              summary: res.outcome.summary,
              tone: res.outcome.tone ?? 'info',
              scopeLabel: res.outcome.scope === 'selection' ? 'Selection' : res.outcome.scope === 'drawing' ? 'Whole drawing' : undefined,
              zero: res.outcome.zero,
              persistent: res.outcome.persistent,
              removedEntities: res.outcome.removedEntities,
              changedIds: res.outcome.changedIds,
              gapPoints: res.outcome.gapPoints,
              details: res.outcome.details,
              // DIST / AREA (stregtype-indgang-01): Copy the number as shown; never cover the measured points.
              ...(res.outcome.measure ? { copyText: res.outcome.measure.copyText, avoidPoints: res.outcome.measure.points } : {}),
              extraAction:
                leaksNextAction ??
                hatchExtraAction ??
                (res.outcome.lockedLayers && res.outcome.lockedLayers.length > 0 ? unlockLayersAction(res.outcome.lockedLayers) : undefined) ??
                (res.outcome.cmd === 'OVERKILL' && res.outcome.scope === 'selection' && res.outcome.zero
                  ? {
                      label: trBi("Run on whole drawing", "Kør på hele tegningen", uiLang),
                      onClick: () => {
                        setSelectedIds(new Set());
                        setTimeout(() => runCommandByNameRef.current?.('OVERKILL'), 0);
                      },
                    }
                  : undefined),
              extraActions: smartDimExtraActions ?? (joinExtraActions && joinExtraActions.length > 0 ? joinExtraActions : undefined),
            },
            doc,
          );
        }
        if (!blockedByTrace && !res.outcome) {
          setCommandOutcome((prev) => outcomeAfterCommandStep(prev, activeCommand?.name ?? res.nextState?.name));
        }
        if (!blockedByTrace && !hasUndoRedo) {
          onAccepted?.();
        }
      }
      // A floating inspector can cover the outer rows even though Smart Dimension keeps the user's zoom.
      if (!blockedByTrace && ((res.nextState?.name === 'SMARTDIM' && res.nextState.pendingEntities?.length) ||
          (activeCommandRef.current?.name === 'SMARTDIM' && res.docPatch))) {
        if (!panelPinnedRef.current.props) setShowPropsPanel(false);
        if (!panelPinnedRef.current.layers) setShowLayersPanel(false);
      }
      if (res.zoomAction === 'extents' || res.zoomAction === 'all') {
        handleZoomExtents();
      } else if (res.zoomAction === 'previous') {
        handleZoomPrevious();
      } else if (windowZoom) {
        if (!blockedByTrace && !windowZoom.restoreViewOnUndo) {
          handleZoomWindow(...windowZoom.window, { onlyIfClipped: windowZoom.onlyIfClipped });
        }
      } else if (res.zoomAction && 'factor' in res.zoomAction) {
        handleZoomFactor(res.zoomAction.factor);
      }
      if (res.openUrl) window.open(res.openUrl, '_blank', 'noopener,noreferrer');
      if (res.downloadFile) void downloadBlobWithUsage(new Blob([res.downloadFile.text], { type: res.downloadFile.mime }), res.downloadFile.name, 'csv');
      if (res.exportAction === 'new') handleNewBlankDrawing();
      // Typed DXFOUT/DWGOUT/SVGOUT ask like the Ribbon after NEST (nest-eksport-rest User Test R1 B1).
      else if (res.exportAction === 'dwg') void exportWithNestChoice('dwg', (sheets) => handleExportDwg(sheets), 'DWGOUT');
      // DWG + DXF: the Package & Export dialog itself offers Sheets only / Whole drawing after NEST.
      else if (res.exportAction === 'dwgModern') openModal('package', 'dwg');
      else if (res.exportAction === 'dxf') void exportWithNestChoice('dxf', (sheets) => handleExportDxf(sheets), 'DXFOUT');
      else if (res.exportAction === 'svg') askSvgExport('SVGOUT');
      else if (res.exportAction === 'svgImport') svgImportInputRef.current?.click();
      else if (res.exportAction === 'aiImport') aiImportInputRef.current?.click();
      else if (res.exportAction === 'save') handleSaveProject();
      else if (res.exportAction === 'saveAll') handleSaveAll();
      else if (res.exportAction === 'batchExportPdf') handleOpenBatchExport('pdf-merged');
      else if (res.exportAction === 'batchExportCad') handleOpenBatchExport('dxf-zip');
      else if (res.exportAction === 'duplicateTab') handleDuplicateTab();
      else if (res.exportAction === 'closeTab') closeTabActionsRef.current.closeActive();
      else if (res.exportAction === 'closeOtherTabs') closeTabActionsRef.current.closeOthers();
      else if (res.exportAction === 'closeAllTabs') closeTabActionsRef.current.closeAll();
      else if (res.exportAction === 'saveCanonicalGit') {
        const canonical = serializeProjectCanonical(doc, { deterministicTimestamp: true });
        void downloadBlobWithUsage(new Blob([canonical], { type: 'application/json' }), `${doc.name}.f2d`, 'f2d');
        appendLogs([`SAVEGIT: Saved deterministic Git-friendly "${doc.name}.f2d".`]);
      }
      else if (res.exportAction === 'shareViewer') {
        if (doc.traces?.some(trace => trace.entities.length)) openModal('shareViewer');
        else saveReviewPage();
      }
      else if (res.exportAction === 'importRedlines') redlinesInputRef.current?.click();
      else if (res.exportAction === 'imageAttach') imageInputRef.current?.click();
      else if (res.exportAction === 'pdfImport') pdfImportInputRef.current?.click();
      else if (res.exportAction === 'pdfAttach') pdfAttachInputRef.current?.click();
      else if (res.exportAction === 'toggleLanguage') handleToggleLanguage();
      else if (res.exportAction === 'xrefAttach') {
        reloadXrefTargetIdRef.current = null;
        xrefInputRef.current?.click();
      } else if (res.exportAction === 'etransmit') handleExportETransmit();
      else if (res.exportAction === 'wblock') handleExportWBlock(res.wblockRequest);
      else if (res.exportAction === 'saveTemplate') handleSaveTemplate();
      else if (res.exportAction === 'oops') handleOops();
      else if (res.exportAction === 'copyClip') handleCopyClip();
      else if (res.exportAction === 'cutClip') handleCutClip();
      // After this result has ended the typed PASTECLIP, so the placement it starts is not ended with it.
      else if (res.exportAction === 'pasteClip') window.setTimeout(() => handlePasteClipRef.current(), 0);
      else if (res.exportAction === 'pasteOrig') handlePasteOrig();
      else if (res.exportAction === 'pasteClipAt' && res.pastePlacement) {
        const pending = pastePlacementRef.current;
        pastePlacementRef.current = null;
        if (pending && pending.tabId === currentTab.tabId) pasteClipboardPayload(pending.payload, res.pastePlacement);
      }
      else if (res.exportAction === 'toggleAcademy') toggleAcademyModeRef.current();
      else if (res.exportAction === 'toggleQuickBar') toggleQuickBandRef.current();
      else if (res.exportAction === 'toggleQuickMeasure') {
        setActiveCommand((prev) =>
          prev?.name === 'MEASUREGEOM' ? null : startCommand('MEASUREGEOM', doc, selectedIds).nextState,
        );
      }

      // LA / LAYER and PROPERTIES commands always open the panel (enforcing < 720px drawer mutual exclusion)
      if (res.togglePanel === 'properties') openPropsPanel(true);
      else if (res.togglePanel === 'layers') openLayersPanel();
      else if (res.togglePanel === 'linetype') openLinetypeChoice();

      if (res.textScreenAction === 'open') setCliHistoryExpanded(true);
      else if (res.textScreenAction === 'close') setCliHistoryExpanded(false);
      else if (res.textScreenAction === 'toggle') setCliHistoryExpanded((v) => !v);

      if (res.clearDialogDraft) clearDialogDraft(res.clearDialogDraft);
      if (res.mtextPoint) {
        const mtextAt = dialogPointFromWorld(res.mtextPoint, doc.ucs);
        clearDialogDraft('MTEXT');
        setMtextDraft({
          text: '',
          px: Number(mtextAt.x.toFixed(3)),
          py: Number(mtextAt.y.toFixed(3)),
        });
      }
      if (res.openDialog) {
        if (res.openDialog === 'layers') openLayersPanel();
        else openDialog(res.openDialog, res.dialogTab);
      }

      if (!preserveActiveCommand) {
        if (res.nextState === null && activeCommandRef.current?.name === 'COPY') {
          finalizeCopyUndoSession();
        }
        if (res.nextState === null && res.openDialog !== 'block') {
          setBlockCreateDraft(null);
        }
        if (res.nextState === null && !suppressResume && suspendedStack.length > 0) {
          const resumed = suspendedStack[suspendedStack.length - 1];
          setSuspendedStack((prev) => prev.slice(0, -1));
          setActiveCommand(resumed);
          appendLogs([`Resuming ${resumed.name}: ${resumed.prompt}`]);
        } else if (!blockedByTrace || res.nextState === null) {
          let nextActive = res.nextState;
          if (res.undoRedo === 'undo' && nextActive && !currentTab.beditSession && currentTab.undoStack.length > 0) {
            nextActive = syncCommandStateWithDoc(nextActive, currentTab.undoStack[currentTab.undoStack.length - 1]);
          }
          setActiveCommand(nextActive);
        } else if (activeCommandRef.current?.pointModifier) {
          setActiveCommand(clearCommandPointModifier(activeCommandRef.current));
        }
      }
      if ((res.expectText || res.focusCli) && !res.openDialog) {
        cliInputRef.current?.focus({ preventScroll: true });
        setTimeout(() => {
          if (!document.querySelector('.modal-card')) {
            cliInputRef.current?.focus({ preventScroll: true });
          }
        }, 0);
      }
      return { blockedByTrace };
    },
    [
      doc,
      currentTab.beditSession,
      currentTab.undoStack,
      suspendedStack,
      runInCommandUndo,
      handleUndo,
      handleRedo,
      mutateTab,
      commitDocChange,
      setSelectedIds,
      appendLogs,
      handleZoomExtents,
      handleZoomWindow,
      handleZoomPrevious,
      handleZoomFactor,
      handleNewBlankDrawing,
      handleExportDwg,
      handleExportDxf,
      handleExportSvg,
      handleSaveProject,
      handleSaveAll,
      handleOpenBatchExport,
      handleDuplicateTab,
      handleExportETransmit,
      handleExportWBlock,
      saveReviewPage,
      handleSaveTemplate,
      handleOops,
      handleCopyClip,
      handleCutClip,
      handlePasteOrig,
      pasteClipboardPayload,
      currentTab.tabId,

      openModal,
      openPropsPanel,
      openLayersPanel,
      confirmArrayCopy,
      uiLang,
      exportWithNestChoice,
      askSvgExport,
      commandOutcome?.dimLayerNotice,
      unlockLayersAction,
      roomTagIncludeNeighborAction,
      hatchGapAction,
      offerWholePart,
      showUnlinkedDimensions,
      currentTab.undoStack,
      currentTab.beditSession,
      showPreviewFeatures,
    ],
  );

  const handleRunHostAction = useCallback(
    (action: string, overrideDoc?: CadDocument, keepDirty = false, payload?: unknown) => {
      const nestTarget = isCadDoc(overrideDoc) ? overrideDoc : exportableDoc;
      if (action === 'save') handleSaveProject(overrideDoc, keepDirty);
      else if (action === 'dxf') {
        warnNestExport('DXFOUT', nestTarget);
        void handleExportDxf(overrideDoc);
      } else if (action === 'dwg') {
        warnNestExport('DWGOUT', nestTarget);
        handleExportDwg(overrideDoc);
      } else if (action === 'svg') {
        warnNestExport('SVGOUT', nestTarget);
        handleExportSvg(overrideDoc);
      }
      else if (action === 'undo') handleUndo();
      else if (action === 'redo') handleRedo();
      // script-svar-01: -WBLOCK and -PLOT in a script write through the same code as the WBLOCK and Plot dialogs.
      else if (action === 'wblock' && payload) void handleExportWBlock(payload as WBlockRequest, undefined, overrideDoc);
      else if (action === 'plotPdf' && payload) {
        const req = payload as ScriptPlotRequest;
        handleExportPdf(req.layout, overrideDoc, req.plotArea, undefined, undefined, req.fileName);
      }
      else if (action === 'open') openFilesDialogRef.current();
      else if (action === 'open-compare') startCompareOpen();
      else if (action === 'placeWireTable') {
        // Wire list -> canvas placement with a table ghost + OSNAP (never dumped at the view centre)
        setSelectedIds(new Set());
        setActiveCommand(createWireTablePlacementState());
        appendLogs(['WIREREPORT: Click where the wire list table goes (top-left corner) · Esc = cancel.']);
      } else if (action.startsWith('command:')) {
        const cmd = action.slice('command:'.length);
        if (cmd === 'AILASER') setAiLaserLoadDrawing(true);
        setTimeout(() => runCommandByNameRef.current?.(cmd), 0);
      }
    },
    [handleSaveProject, handleExportDxf, handleExportDwg, handleExportSvg, handleUndo, handleRedo, setSelectedIds, appendLogs, warnNestExport, exportableDoc, handleExportWBlock, handleExportPdf, startCompareOpen],
  );

  const finishBlockBeforeLayout = trBi(
    'BEDIT: Finish block editing with BSAVE or BCLOSE before switching to a layout.',
    'BEDIT: Afslut blokredigeringen med BSAVE eller BCLOSE, før du skifter til et layout.',
    uiLang,
  );
  /** The Model/layout tabs and Find & Replace (a match on another sheet) switch space the same way. */
  const switchSpace = (space: string) => {
    if (currentTab.beditSession && space !== 'model') {
      appendLogs([finishBlockBeforeLayout]);
      return;
    }
    if (activeCommand?.name === 'MVIEW') {
      appendLogs(['MVIEW: Placement ended on tab selection. Existing viewports are unchanged.']);
    }
    clearAllCommands();
    // A selection belongs to one space (a layout title block is not in Model Space and vice versa).
    if (space !== doc.activeSpace) setSelectedIds(new Set());
    commitDocChange((d) => ({ ...d, activeSpace: space }), false);
  };
  const rejectModelCommandInPaperSpaceRef = useRef<((cmd: string, opts?: { logCmdHeader?: boolean }) => void) | null>(null);
  const rejectModelCommandInPaperSpace = useCallback(
    (cmd: string, opts?: { logCmdHeader?: boolean }) => {
      recordUsageFriction('command_rejected');
      clearCliHint();
      clearRibbonHighlight();
      if (selectedIds.size > 0) setSelectedIds(new Set());
      const layoutName = doc.layouts.find((l) => l.id === doc.activeSpace)?.name ?? 'Paper Space';
      const msg = `Paper Space is active ("${layoutName}"): "${cmd}" targets Model Space geometry. Switch to Model Space (click "Model") first.`;
      appendLogs(opts?.logCmdHeader ? [`> ${cmd}`, msg] : [msg]);
      publishOutcome(
        {
          cmd,
          summary: msg,
          tone: 'warn',
          zero: true,
          persistent: true,
          extraAction: {
            label: trFmt('Switch to {tab}', { tab: tUi('status.model', uiLang) }, uiLang),
            tone: 'primary',
            testId: 'outcome-switch-model-btn',
            onClick: () => {
              setCommandOutcome(null);
              switchSpace('model');
            },
          },
        },
        doc,
      );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [doc, selectedIds.size, uiLang, appendLogs, publishOutcome],
  );
  rejectModelCommandInPaperSpaceRef.current = rejectModelCommandInPaperSpace;
  // A Preview command typed (or repeated) in the Command Line while Preview is off: explain it, and let one click turn
  // Preview on and then start the command. History and notice stay in English and are translated when shown.
  const showPreviewGateNotice = useCallback(
    (cmd: string, typed: string, group: FeatureGroupSpec) => {
      recordUsageFriction('command_rejected');
      clearCliHint();
      clearRibbonHighlight();
      appendLogs([`> ${typed.trim().toUpperCase()}`, previewGateLogLine(cmd, group)]);
      publishOutcome({
        cmd,
        summary: previewGateSummary(group),
        tone: 'info',
        zero: true,
        persistent: true,
        extraAction: {
          label: previewGateButtonLabel(uiLang),
          tone: 'primary',
          testId: 'preview-gate-enable-btn',
          onClick: () => {
            setCommandOutcome(null);
            handleUpdateShowPreviewFeatures(true);
            // Next tick: the command runs with Preview already on.
            setTimeout(() => runCommandByNameRef.current?.(typed, true), 0);
          },
        },
      });
    },
    [appendLogs, publishOutcome, handleUpdateShowPreviewFeatures, uiLang],
  );

  const showAllLayers = useCallback(() => {
    commitDocChange(
      (d) => setAllXrefLayers({
        ...d,
        preIsolateLayers: undefined,
        layers: d.layers.map((l) => ({ ...l, visible: true, frozen: false })),
        layerIsolation: undefined,
      }, { visible: true, frozen: false }),
      !doc.activeTraceId,
      { undoLabel: 'All Layers On' },
    );
    appendLogs(['All layers turned On and Thawed.']);
  }, [appendLogs, commitDocChange, doc.activeTraceId]);

  const runCommandByName = useCallback(
    (rawCmd: string, fromCli = false, selectionOverride?: ReadonlySet<string>, inputSource?: UsageInputSource) => {
      const upper = rawCmd.trim().toUpperCase();
      if (!upper) return;
      followLogs();
      if (shouldDismissMenusOnCommand(upper)) setCommandStartSeq((n) => n + 1);
      const effectiveSource: UsageInputSource = inputSource ?? (fromCli ? 'cli' : 'ribbon');

      const emitAcceptedCliSpotlight = (spotlightCmd: string) => {
        if (!fromCli) return;
        const uiCmd = spotlightCmd === 'U' ? 'UNDO' : spotlightCmd;
        const visibleTabs = getEffectiveRibbonTabs(showPreviewFeatures, hiddenRibbonTabs);
        if (
          isCommandVisibleInUi(uiCmd, showPreviewFeatures) &&
          hasVisibleRibbonLocation(spotlightCmd, showPreviewFeatures, aiEnabled, visibleTabs)
        ) {
          triggerCliRibbonSpotlight(spotlightCmd);
        } else {
          clearRibbonHighlight();
        }
      };

      // 1. Check registered AutoLISP c:* commands for CLI invocations only (UI/Ribbon buttons keep canonical identity)
      const lispCmdKey = upper.startsWith('C:') ? upper.slice(2) : upper;
      const lookupLisp = (k: string) => currentTab.lispCommands[k] ?? currentTab.lispCommands[`C:${k}`];
      // A user alias may point at a LISP command (e.g. NR -> NUMMERER).
      // A shortcut runs LISP only when saved as C:NAME or when its target is not a built-in command
      // (so HUL → CIRCLE keeps drawing a normal circle even after a c:CIRCLE is loaded). A word that became a
      // built-in alias later (NR → SU with c:SU loaded) keeps running the user's LISP command.
      const rawAliasTarget = fromCli ? effectiveAliases?.[lispCmdKey]?.toUpperCase() : undefined;
      const aliasTarget =
        rawAliasTarget && (rawAliasTarget.startsWith('C:') || !isEarlierBuiltinWord(rawAliasTarget)) ? rawAliasTarget.replace(/^C:/, '') : undefined;
      const registeredLisp = fromCli ? (lookupLisp(lispCmdKey) ?? (aliasTarget ? lookupLisp(aliasTarget) : undefined)) : undefined;
      if (registeredLisp) {
        recordUsageCommand('LISP_RUN', effectiveSource, { isCustomLisp: true });
        clearRibbonHighlight();
        // Paper Space is guarded per command inside the LISP engine ((command …), entmake/entmod/entdel).
        const invokeExpr = `(c:${registeredLisp.replace(/^c:/i, '')})`;
        const hostHist: HostHistoryState = currentTab.beditSession
          ? {
              undoStack: currentTab.beditSession.undoStack,
              redoStack: currentTab.beditSession.redoStack,
              undoGroupStarts: currentTab.beditSession.undoGroupStarts,
              undoMarks: currentTab.beditSession.undoMarks,
              undoControl: currentTab.beditSession.undoControl,
              undoAuto: currentTab.beditSession.undoAuto,
            }
          : {
              undoStack: currentTab.undoStack,
              redoStack: currentTab.redoStack,
              undoGroupStarts: currentTab.undoGroupStarts,
              undoMarks: currentTab.undoMarks,
              undoControl: currentTab.undoControl,
              undoAuto: currentTab.undoAuto,
            };
        const res = runAutoLisp(invokeExpr, doc, currentTab.lispEnv, hostHist, { selection: selectedIds });
        if (res.error) {
          appendLogs([`> ${upper}`, `CAD LISP Error: ${res.error}`]);
        } else {
          const undoMeta = res.undoMetaMutated
            ? { undoGroupStarts: res.undoGroupStarts, undoMarks: res.undoMarks, undoControl: res.undoControl, undoAuto: res.undoAuto }
            : undefined;
          if (res.hostHistoryMutated && res.undoStack && res.redoStack) {
            applyScriptHistoryResult(res.doc, res.undoStack, res.redoStack, undoMeta, undefined, 'CAD LISP Console');
          } else {
            if (res.doc !== doc) commitDocChange(() => res.doc, true, { preFinalized: true, undoLabel: 'CAD LISP Console' });
            if (undoMeta) updateUndoMeta(undoMeta);
          }
          mutateTab((tab) => ({ ...tab, lispEnv: res.env }));
          setCommandOutcome((prev) =>
            prev && (prev.cmd === 'UNKNOWN_CMD' || (prev.zero && (prev.cmd === 'SMARTDIM' || prev.cmd === 'JOIN')))
              ? null
              : prev,
          );
          setUxOverlay((prev) => (prev?.gapFor?.whenIdle ? withoutGapMarks(prev) : prev));
          appendLogs([`> ${upper}`, ...res.output, `CAD LISP c:${registeredLisp.replace(/^c:/i, '')} finished.`]);
          // Bring new AND changed objects into view (a moved object may have left the screen).
          const lispDiff = diffDrawing(doc, res.doc);
          const touchedIds = [...lispDiff.created, ...lispDiff.changedIds];
          if (touchedIds.length) handleRevealEntities(res.doc, touchedIds);
          // Deletions are a visible result too: step the console aside on narrow screens.
          if (touchedIds.length || lispDiff.deleted > 0) stepConsoleAsideForResult();
          const hostActions =
            res.requestedHostActions ?? (res.requestedActions ?? []).map((a) => ({ action: a, doc: res.doc, keepDirty: false }));
          for (const ha of hostActions) handleRunHostAction(ha.action, ha.doc, ha.keepDirty);
        }
        return;
      }

      // -LAYER and -ARRAY have their own typed prompts; every other dash word runs the command without the dash.
      // Only CLI-typed invocations apply user customAliases; Ribbon/UI clicks always keep canonical tool identity!
      const resolved = dashCommandName(upper) ?? resolveCommandName(rawCmd, fromCli ? effectiveAliases : undefined);
      if (!resolved) {
        if (fromCli) recordUsageFriction('cli_unknown_cmd');
        clearCliHint();
        clearRibbonHighlight();
        setUxOverlay((prev) => (prev?.gapFor?.whenIdle ? withoutGapMarks(prev) : prev));
        // A shortcut that points at a LISP command which is not loaded (e.g. NR → NUMMERER in a new session).
        const shortcutTarget = fromCli ? effectiveAliases?.[rawCmd.trim().toUpperCase()] : undefined;
        // A word for something Desk2D does not have: say so and name the closest thing that does the same.
        // Never for the user's own word followed by more text ("DIMOBLIQUE 30" with a shortcut or c:DIMOBLIQUE).
        const ownWord = fromCli && isOwnCommandWord(rawCmd, effectiveAliases, (k) => !!lookupLisp(k));
        const unavailable = shortcutTarget || ownWord ? null : unavailableCommandLines(rawCmd);
        // "stiplet", "dashed" … Entered: name the Linetype choice instead of only "Unknown command" (stregtype-indgang-01).
        const linetypeHint = !shortcutTarget && !ownWord && !unavailable && isLinetypeWord(rawCmd, uiLang) ? [UNAVAILABLE_TEXT.linetypeWord] : [];
        const layerArgHint = shortcutTarget || ownWord || unavailable ? null : layerWithArgumentHint(rawCmd);
        const trimmedRaw = rawCmd.trim();
        const suggestions =
          shortcutTarget || unavailable || layerArgHint
            ? []
            : suggestClosestCommands(trimmedRaw, {
                showPreviewFeatures,
                customAliases: fromCli ? effectiveAliases : undefined,
                lispCommands: fromCli ? currentTab.lispCommands : undefined,
                aiEnabled,
              });
        appendLogs([
          `> ${upper}`,
          ...(shortcutTarget
            ? [`${trimmedRaw.toUpperCase()} runs ${shortcutTarget.toUpperCase().replace(/^C:/, '')}, a LISP command that is not loaded in this drawing. Load it in Tools → LISP (or tick "Load in every drawing" there).`]
            : unavailable ?? (layerArgHint ? [layerArgHint] : null) ??
              (suggestions.length > 0
                ? [`Unknown command "${trimmedRaw}". Did you mean: ${suggestions.map((s) => s.label).join(', ')}?`]
                : [`Unknown command "${trimmedRaw}". Type HELP for all 155+ commands.`])),
          ...linetypeHint,
        ]);
        if (fromCli && !shortcutTarget && !unavailable) {
          if (suggestions.length > 0) {
            publishOutcome({
              cmd: 'UNKNOWN_CMD',
              hideCmdBadge: true,
              summary: `Unknown command "${trimmedRaw}". Did you mean:`,
              tone: 'info',
              zero: true,
              persistent: true,
              extraActions: suggestions.map((s, idx) => ({
                label: s.label,
                tone: idx === 0 ? 'primary' : 'default',
                testId: `outcome-suggest-btn-${idx}`,
                onClick: () => {
                  setCommandOutcome(null);
                  runCommandByNameRef.current?.(s.submitToken, true);
                },
              })),
            });
          } else {
            publishOutcome({
              cmd: 'UNKNOWN_CMD',
              hideCmdBadge: true,
              summary: `Unknown command "${trimmedRaw}". Type HELP for all 155+ commands.`,
              tone: 'info',
              zero: true,
            });
          }
        }
        return;
      }

      // One shared Preview check from featureRegistry for everything typed or repeated in the Command Line.
      // Ribbon, menus, scripts, LISP and MCP keep their own paths (docs/FEATURE_GRADUATION.md §1.3).
      if (effectiveSource === 'cli') {
        const previewGroup = getPreviewGateForCommand(resolved, showPreviewFeatures);
        if (previewGroup) {
          showPreviewGateNotice(resolved, rawCmd, previewGroup);
          return;
        }
      }

      // Starting any other command clears idle HATCHLEAKS canvas markers & outcome bar.
      if (resolved !== 'HATCHLEAKS' && uxOverlayRef.current?.gapFor?.command === 'HATCHLEAKS') {
        setUxOverlay(withoutGapMarks);
        setCommandOutcome((prev) => (prev?.cmd === 'HATCHLEAKS' ? null : prev));
      }

      if (resolved === 'ISOLINK' && (currentTab.beditSession || doc.activeTraceId)) {
        const note = isoLinkText('modelOnly');
        clearCliHint();
        clearRibbonHighlight();
        appendLogs([`> ${resolved}`, note]);
        setFileNotice(commandHistoryLine(note, uiLang));
        return;
      }
      if (doc.isoLinks?.length && (resolved === 'CUTLIST' || resolved === 'KERFCOMP' || resolved === 'GCODEOUT' || resolved === 'GEOMDOCTOR' || resolved === 'OVERKILL')) {
        setFileNotice(isoCutNotice(uiLang));
      }
      if (resolved === 'BSAVE') {
        recordUsageCommand(resolved, effectiveSource);
        handleSaveBedit();
        return;
      }
      if (resolved === 'BCLOSE') {
        recordUsageCommand(resolved, effectiveSource);
        handleCloseBedit();
        return;
      }
      if (resolved === 'MAKERAIL' && (currentTab.beditSession || doc.activeTraceId || doc.activeSpace !== 'model')) {
        appendLogs(['Select one unlocked horizontal or vertical line in model space.']);
        return;
      }
      if (resolved === 'TRACE' && currentTab.beditSession) {
        recordUsageFriction('command_rejected');
        clearCliHint();
        clearRibbonHighlight();
        appendLogs(['> TRACE', 'TRACE is not available inside Block Editor (BEDIT). Save or close the block first.']);
        return;
      }
      if (resolved === 'PURGE' && doc.activeTraceId) {
        recordUsageFriction('command_rejected');
        clearCliHint();
        clearRibbonHighlight();
        appendLogs(['> PURGE', 'TRACE mode active: click Exit Trace in the blue bar, then run PURGE on the base drawing.']);
        return;
      }
      if (resolved === 'RENAME' && currentTab.beditSession) {
        recordUsageFriction('command_rejected');
        clearCliHint();
        clearRibbonHighlight();
        appendLogs(['> RENAME', 'RENAME: Save or close the Block Editor (BEDIT) first, then rename.']);
        return;
      }
      if (resolved === 'PURGE' && currentTab.beditSession) {
        recordUsageFriction('command_rejected');
        clearCliHint();
        clearRibbonHighlight();
        appendLogs(['> PURGE', 'PURGE is not available inside Block Editor (BEDIT). Save or close the block first.']);
        return;
      }
      if (resolved === 'PURGE' && !fromCli) {
        showAcademyFilmForButtonRef.current(resolved);
        recordUsageCommand(resolved, effectiveSource);
        const preview = purgeDocument(doc);
        const totalUnused = preview.removedLayers.length + preview.removedBlocks.length;
        if (totalUnused === 0) {
          appendLogs(['> PURGE', 'PURGE: No unused layers or block definitions found.']);
          publishOutcome({
            cmd: 'PURGE',
            summary: trBi("No unused layers or blocks found.", "Ingen ubrugte lag eller blokke fundet.", uiLang),
            tone: 'info',
            zero: true,
          });
        } else {
          openToolPanel('purge');
          appendLogs([`> PURGE`, `PURGE: ${purgeFoundText(preview.removedLayers.length, preview.removedBlocks.length)}`]);
        }
        return;
      }
      if (
        currentTab.beditSession &&
        (resolved === 'CONSTRAINTINFER' ||
          resolved === 'GEOMCONSTRAINT' ||
          resolved === 'DIMCONSTRAINT' ||
          resolved === 'AUTOCONSTRAINT' ||
          resolved === 'DELCONSTRAINT' ||
          DIRECT_GEOM_CONSTRAINT_NAMES.has(resolved) ||
          DIRECT_DIM_CONSTRAINT_NAMES.has(resolved))
      ) {
        recordUsageFriction('command_rejected');
        clearCliHint();
        clearRibbonHighlight();
        appendLogs([
          `> ${resolved}`,
          `${resolved} is not available inside Block Editor (BEDIT) — save or close the block first.`,
        ]);
        return;
      }

      // These commands can switch to a layout, whose viewports would show the isolated block.
      if (currentTab.beditSession && (resolved === 'PSPACE' || resolved === 'MVIEW' || resolved === 'VPLAYER')) {
        appendLogs([`> ${resolved}`, finishBlockBeforeLayout]);
        return;
      }

      // Interactive MSPACE navigates a viewport, never the model drawing.
      // Keep scripts' document-space semantics separate from this UI state.
      if (sheetView && (resolved === 'MSPACE' || resolved === 'PSPACE')) {
        if (resolved === 'MSPACE') {
          setSelectedIds(new Set());
          sheetView.enter(sheetView.vp?.id ?? sheetView.views[0].id);
        }
        else sheetView.leave();
        return;
      }
      if (sheetView?.inside && !['LAYOUT', 'PROPERTIES', 'UNDO', 'REDO'].includes(resolved)) sheetView.leave();

      // Protect Model Space geometry whenever Paper Space is active: only allow sheet-safe/navigation/read-only commands,
      // and NEVER silently switch to Model Space and run destructive edits (e.g. ERASE ALL / EXPLODE ALL) against Model geometry!
      const paperSpaceSafe = [
        'TOOLPALETTES', 'SCALEBAR', 'NORTHARROW',
        'PLOT', 'PUBLISH', 'TILEDPLOT', 'SHEETSET', 'LANGUAGE', 'LAYOUT', 'MVIEW', 'PSPACE', 'MSPACE', 'PAGESETUP',
        'DWGOUT', 'DXFOUT', 'SVGOUT', 'SAVE', 'SAVEAS', 'SAVEALL', 'EXPORTALLPDF', 'BATCHEXPORT', 'SPLITPARTS', 'RENAMEDWG',
        'DUPLICATETAB', 'CLOSE', 'CLOSEOTHERS', 'CLOSEALL',
        'HELP', 'TEXTSCR', 'GRAPHSCR', 'FEEDBACK', 'CHECKUPDATE', 'UNITS', 'LAYER', '-LAYER', 'PROPERTIES', 'LINETYPE', 'CAL',
        'UNDO', 'REDO', 'ZE', 'ZA', 'ZW', 'ZOOM', 'PAN', 'ISOPLANE',
        'ORTHO', 'GRID', 'SNAP', 'POLAR', 'OSNAP', 'OTRACK', 'DYNMODE', 'LWT', 'CONSTRAINTINFER',
        'LIST', 'COUNT', 'DIST', 'ID', 'AREA', 'MEASUREGEOM', 'VIEW', 'REGEN', 'REDRAW',
        'DIMSTYLE', 'DIMLUNIT', 'STYLE', 'LAYERSTATE', 'PLOTSTYLE', 'CTB', 'ALIASEDIT', 'CUI',
        'COMPARE', 'DWGCOMPARE', 'DATAEXTRACTION', 'DX', 'PREEXPORTAUDIT', ...SHEET_PAPER_SPACE_SAFE_COMMANDS, ...(ENABLE_AI || LOCAL_CHAT ? ['AICHAT'] : []), ...(ENABLE_MCP ? ['AICONNECT', 'AISCRIPT'] : []),
        // Block fields only change block definitions / attribute values (title blocks usually sit on a layout).
        'ATTDEF', 'ATTEDIT', 'ATTSYNC',
        // Find & Replace searches Model and every layout, and never changes a locked layer.
        'FIND',
        // WBLOCK only reads: on a layout it saves the selected (title) block, or lets you click one on the sheet.
        'WBLOCK',
        // Opening the Script Console is safe; the LISP/.scr engines guard Paper Space per command when they run,
        // and JavaScript refuses at Run with a 1-step remedy (the code can still be read, loaded and edited).
        'APPLOAD', 'SCRIPT', 'JSRUN',
        // SMARTDIM checks activeSpace itself and offers a 1-click "Switch to Model" guidance bar without editing Model.
        'SMARTDIM',
      ].includes(resolved);
      recordDiagnosticCommand(resolved);
      if (resolved === 'FEEDBACK') {
        recordUsageCommand(resolved, effectiveSource);
        emitAcceptedCliSpotlight('FEEDBACK');
        const mode = upper === 'FEATUREREQUEST' ? 'feature' : 'bug';
        openModal('feedback', mode);
        appendLogs([`> ${upper}`, 'Opened Bug Report & Feature Request dialog.']);
        return;
      }
      if (resolved === 'CHECKUPDATE') {
        recordUsageCommand(resolved, effectiveSource);
        openModal('update');
        appendLogs([`> ${upper}`]);
        const reportFailure = () => appendLogs([`CHECKUPDATE: ${tUi('update.dialog.errorCheckTitle', editLangRef.current)}`]);
        void checkForAppUpdates({ manual: true }).then((result) => {
          if (result.status === 'error' || result.errorPhase === 'check') reportFailure();
        }, reportFailure);
        return;
      }
      // Laser-Heal (F-002) is a Preview feature. Typed commands meet the shared Preview gate above; from any other
      // source (scripts, LISP, MCP) LASERHEAL shows the same notice with "Turn on Preview" instead of opening.
      if (resolved === 'LASERHEAL' && !isFeatureEnabled('laser_heal', showPreviewFeatures)) {
        showPreviewGateNotice(resolved, rawCmd, getFeatureSpec('laser_heal'));
        return;
      }
      if (ENABLE_MCP && (resolved === 'AICHAT' || resolved === 'AICONNECT' || resolved === 'AISCRIPT') && !aiEnabled) {
        appendLogs([trBi("AI is experimental. Enable “Show Preview / Experimental Features” in desktop Settings.", "AI er eksperimentel. Slå “Show Preview / Experimental Features” til under Settings i desktopappen.", uiLang)]);
        return;
      }
      // Sketch dimensions are a Preview feature: the default (core) program refuses the command with a way forward.
      if (resolved === 'SKETCHDIM' && !isFeatureEnabled('sketch_dimensions', showPreviewFeatures)) {
        appendLogs([
          `> ${upper}`,
          'SKETCHDIM is a Preview feature. Turn on “Show Preview / Experimental Features” in Settings to use Sketch Dim.',
        ]);
        return;
      }
      if (ENABLE_MCP && resolved === 'AICONNECT') {
        recordUsageCommand(resolved, effectiveSource);
        emitAcceptedCliSpotlight('AICONNECT');
        setShowAgentConnect(true);
        appendLogs(['> AICONNECT', trBi('Opened Connect AI Agent. Check connection options for this edition.', 'Forbind AI-agent er åbnet. Se mulighederne for denne udgave.', uiLang)]);
        return;
      }
      if (ENABLE_MCP && resolved === 'AISCRIPT') {
        recordUsageCommand(resolved, effectiveSource);
        emitAcceptedCliSpotlight('AISCRIPT');
        openScriptConsole(scriptConsole.open ? scriptConsole.lang : 'lisp', true);
        appendLogs(['> AISCRIPT', trBi(
          'Opened AI script help in Scripts & Macros. Describe the task; nothing runs until you click Run.',
          'AI-hjælp til scripts er åbnet i Scripts & makroer. Beskriv opgaven; intet kører, før du klikker på Kør.',
          uiLang,
        )]);
        return;
      }
      if ((ENABLE_AI || LOCAL_CHAT) && resolved === 'AICHAT') {
        recordUsageCommand(resolved, effectiveSource);
        emitAcceptedCliSpotlight('AICHAT');
        openAiPanel();
        appendLogs(['> AICHAT', 'Opened AI Chat.']);
        return;
      }
      if (doc.activeSpace !== 'model' && !paperSpaceSafe && !runsOnSheet(doc, resolved) && !(typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M14_PAPER_SPACE_ALLOW_DRAW'))) {
        rejectModelCommandInPaperSpace(resolved, { logCmdHeader: true });
        return;
      }
      recordUsageCommand(resolved, effectiveSource);
      if (resolved === 'PSPACE' && selectedIds.size > 0) {
        setSelectedIds(new Set());
      }

      const isTransparent = TRANSPARENT_COMMANDS.has(resolved) && activeCommand !== null;
      // Academy Mode: a transparent 'ZOOM inside LINE keeps the LINE film.
      if (!isTransparent) showAcademyFilmRef.current(resolved);
      if (!isTransparent) {
        setCommandOutcome((prev) => outcomeAfterCommandStart(prev));
        pendingWorkflowDoneRef.current = null;
        setLastCommandName(resolved);
        // Quick Bar: only on this computer, never part of the usage statistics.
        if (quickBandOnRef.current) noteQuickBandCommand(resolved);
        if (suspendedStack.length > 0) setSuspendedStack([]);
      }

      // Direct inline arguments on 2-word commands: `ORTHO ON`, `GRID OFF`, `ZOOM 2x`, `ZOOM 0.5XP`, `'ZOOM 2x`
      const strippedTokens = upper.replace(/^'+/, '').replace(/^[_.-]+/, '').split(/\s+/);
      if (DRAFTING_TOGGLE_COMMANDS.has(resolved)) {
        const argTok = strippedTokens.length >= 2 ? strippedTokens[1] : undefined;
        appendLogs([`> ${isTransparent ? "'" : ''}${resolved}${argTok ? ` ${argTok}` : ''}`]);
        const res = applyDraftingToggle(resolved, argTok, doc);
        if (!res.docPatch) {
          applyActionResult(res, isTransparent);
          clearCliHint();
          clearRibbonHighlight();
        } else {
          applyActionResult(
            res,
            isTransparent,
            false,
            !isTransparent ? () => emitAcceptedCliSpotlight(resolved) : undefined,
          );
        }
        return;
      }
      if (resolved === 'UNDO' && (panelUndo || (activeCommand && activeCommand.name !== 'UNDO'))) {
        // Counted UNDO and Back must not bypass the panel boundary either.
        handleUndo();
        return;
      }
      if (resolved === 'UNDO') {
        if (strippedTokens[0] === 'U' && strippedTokens.length === 1) {
          appendLogs(['> U']);
          handleUndo(false, (outcome) => {
            if (outcome === 'ok') emitAcceptedCliSpotlight('U');
            else clearRibbonHighlight();
          });
          return;
        }
        clearRibbonHighlight();
        if (strippedTokens.length >= 2) {
          applyInteractiveUndoOption(strippedTokens[1], strippedTokens[2]);
          return;
        }
        appendLogs(['> UNDO']);
        setActiveCommand({
          name: 'UNDO',
          step: 0,
          prompt: 'UNDO Enter number of operations to undo or [Auto/Control/BEgin/End/Mark/Back] <1>:',
          options: [
            { label: 'BEgin', keyword: 'BE' },
            { label: 'End', keyword: 'E' },
            { label: 'Mark', keyword: 'M' },
            { label: 'Back', keyword: 'B' },
            { label: 'Control', keyword: 'C' },
            { label: 'Auto', keyword: 'A' },
          ],
          points: [],
        });
        return;
      }
      if (resolved === 'ZOOM' && strippedTokens.length >= 2 && /^\d*\.?\d+(?:XP|X)?$/i.test(strippedTokens[1])) {
        const f = parseFloat(strippedTokens[1].replace(/(?:XP|X)$/i, ''));
        if (Number.isFinite(f) && f > 1e-4 && f <= 1000) {
          handleZoomFactor(f);
          appendLogs([`> ${isTransparent ? "'" : ''}ZOOM ${strippedTokens[1]}`, `Zoomed by ${f}x.`]);
          return;
        }
      }

      // `GROUP Sofa`: the rest of the line is the group's name, as typed (gruppe-navn-01).
      const typedGroupName = resolved === 'GROUP' ? rawCmd.trim().replace(/^\S+\s*/, '') : '';
      appendLogs([`> ${isTransparent ? "'" : ''}${resolved}${typedGroupName ? ` ${typedGroupName}` : ''}`]);
      // A command started while stamping symbols must never act on the last stamp as a noun-first selection
      const replacesPlacement = !isTransparent && activeCommand?.name === 'PLACEBLOCK';
      if (replacesPlacement && selectedIds.size > 0) setSelectedIds(new Set());
      if (!isTransparent && toolPanel?.id === 'array' && (resolved === 'ARRAY' || resolved === 'ARRAYEDIT')) {
        closeToolPanel();
      }
      let res = startCommandInSpace(resolved, doc, replacesPlacement ? new Set<string>() : (selectionOverride ?? selectedIds), {
        groupName: typedGroupName || undefined,
        keepIsometric: activeCommand?.name === 'ELLIPSE' && activeCommand.mode?.startsWith('ISO'),
      });
      if (resolved === 'SCALEBAR' || resolved === 'NORTHARROW') {
        if (doc.activeTraceId) {
          appendLogs(['TRACE mode active: exit Trace before placing new symbol block definitions.']);
          return;
        }
        requestSymbolLibraryCategory('Site');
        if (!res.openDialog) openModal('palettes');
        const def = res.nextState?.pendingBlockDef;
        if (def) setPlacingSymbol({ key: def.name, label: trUi(resolved === 'SCALEBAR' ? 'Scale bar' : 'North arrow', uiLang),
          sourceName: resolved === 'SCALEBAR' ? def.name : 'NORTH-ARROW' });
      }
      // One-line `ZOOM P` / `ZOOM O` (also transparent inside another command) answer the ZOOM prompt at once.
      const zoomOption = resolved === 'ZOOM' && strippedTokens.length === 2 && /^(P|PREVIOUS|O|OBJECT)$/i.test(strippedTokens[1]) ? strippedTokens[1] : null;
      const inlineOption = (resolved === 'DIMLUNIT' || resolved === 'UNITSWITCH') && strippedTokens.length === 2
        ? strippedTokens[1] : zoomOption;
      if (inlineOption && res.nextState) {
        res = handleCommandInputInSpace(res.nextState, inlineOption, doc, null, 10 / Math.max(doc.camera.zoom, MIN_CAMERA_ZOOM));
      }
      // `DRAWORDER F` / `B` / `A` / `U` (the right-click menu items): with objects selected, the option is answered at once.
      const drawOrderOption = resolved === 'DRAWORDER' && strippedTokens.length === 2 && /^(F|FRONT|B|BACK|A|ABOVE|U|UNDER)$/i.test(strippedTokens[1]) ? strippedTokens[1] : null;
      if (drawOrderOption && res.nextState?.name === 'DRAWORDER' && res.nextState.step === 0) {
        res = handleCommandInputInSpace(res.nextState, drawOrderOption, doc, null, 10 / Math.max(doc.camera.zoom, MIN_CAMERA_ZOOM));
      }
      // LIST finishes synchronously. There is no active command for the
      // canvas to observe, and the reported objects must stay selected.
      if (resolved === 'LIST' && res.executed) setGripCancelToken(n => n + 1);
      const rejectedAtStart = isCommandStartRejected(res);
      if (isTransparent && res.nextState !== null) {
        // Multi-step transparent command ('ZOOM, 'ZW, 'PAN, '-LAYER): push onto suspendedStack & resume automatically when done!
        setSuspendedStack((prev) => [...prev, activeCommand!]);
        applyActionResult(res, false, true);
        return;
      }
      if (rejectedAtStart) {
        recordUsageFriction('command_rejected');
        applyActionResult(res, isTransparent, !isTransparent);
        clearCliHint();
        clearRibbonHighlight();
        return;
      }
      applyActionResult(
        res,
        isTransparent,
        !isTransparent,
        !isTransparent ? () => emitAcceptedCliSpotlight(resolved) : undefined,
      );
    },
    [
      activeCommand,
      suspendedStack.length,
      currentTab,
      applyScriptHistoryResult,
      updateUndoMeta,
      applyInteractiveUndoOption,
      handleUndo,
      panelUndo,
      doc,
      selectedIds,
      mutateTab,
      appendLogs,
      applyActionResult,
      commitDocChange,
      setSelectedIds,
      handleSaveBedit,
      handleCloseBedit,
      finishBlockBeforeLayout,
      handleZoomFactor,
      handleRunHostAction,
      openModal,
      toolPanel?.id,
      closeToolPanel,
      showPreviewFeatures,
      showPreviewGateNotice,
      publishOutcome,
      aiEnabled,
      uiLang,
      hiddenRibbonTabs,
      effectiveAliases,
      handleRevealEntities,
      stepConsoleAsideForResult,
      handleSelectLanguage,
      uiLang,
      openScriptConsole,
      scriptConsole.open,
      scriptConsole.lang,
      followLogs,
    ],
  );
  runCommandByNameRef.current = runCommandByName;
  applyActionResultRef.current = applyActionResult;
  const stableRibbonRunCommand = useCallback((cmd: string) => runCommandByNameRef.current?.(cmd), []);

  // Snapshot the state before each instant key, including its in-command undo stack.
  // A click, a different placement or a completed step invalidates the chain.
  const placeInstantKeyRef = useRef<PlacementTyping | null>(null);
  useLayoutEffect(() => {
    if (placeInstantKeyRef.current?.after !== activeCommand) placeInstantKeyRef.current = null;
  }, [activeCommand]);

  const retractPlacementKeys = useCallback((keys: PlacementKey[]) => {
    const removed = new Set(keys.flatMap(k => k.logs));
    setHistory(prev => ({ ...prev, entries: prev.entries.filter(entry => !removed.has(entry)) }));
    setActiveCommand(keys[0].before);
    return keys[0].before;
  }, []);

  // Abandon an editable draft just as if it had been erased. A bare F or R
  // has no draft and must still affect the next click.
  const discardPlacementDraft = useCallback(() => {
    const pending = placeInstantKeyRef.current;
    if (!pending?.shown || pending.after !== activeCommandRef.current) return;
    placeInstantKeyRef.current = null;
    cliActions.current?.clear();
    return retractPlacementKeys(pending.keys.slice(-pending.shown.length));
  }, [retractPlacementKeys]);

  const onPlacementDraft = useCallback((text: string) => {
    forwardDraft(text);
    const pending = placeInstantKeyRef.current;
    // Explicitly editing away the displayed prefix also erases those keystrokes.
    if (!pending?.shown || pending.after !== activeCommandRef.current) return;
    if (!text.toUpperCase().startsWith(pending.shown)) {
      placeInstantKeyRef.current = null;
      retractPlacementKeys(pending.keys.slice(-pending.shown.length));
      return;
    }
    // R + A might start RAY. Once the draft is clearly a separate answer
    // (R then ANGLE), leave the rotation alone and display just that answer.
    const answer = text.slice(pending.shown.length);
    if (answer.length > 1 && isPlacementWord(pending.after, answer.toUpperCase(), effectiveAliases) &&
        !placementPrefix(pending.shown, answer, effectiveAliases)) {
      placeInstantKeyRef.current = null;
      return answer;
    }
  }, [forwardDraft, retractPlacementKeys, effectiveAliases]);

  const handleCliSubmit = useCallback(
    (rawInput: string, inputMeta?: CommandPointMeta, restoreOnRefusal = false, placementBefore?: ActiveCommandState) => {
      followLogs();
      const trimmed = rawInput.trim();
      // "R Enter" / "F Enter" typed on the command line while stamping (the option habit): the R or F already acted, so
      // this Enter only confirms it and does not end the placement (lagpanel-fokus-01).
      const lastInstant = placeInstantKeyRef.current;
      placeInstantKeyRef.current = null;
      if (
        !trimmed &&
        lastInstant?.inCli &&
        performance.now() - lastInstant.at < 1000 &&
        (activeCommand?.name === 'PLACEBLOCK' || (activeCommand?.name === PLACE_ENTITIES_CMD && Boolean(activeCommand.placeStamp)))
      ) {
        return;
      }
      if (activeCommand?.name === 'UX_PICK' && trimmed.toUpperCase() === 'U') {
        handleUndo();
        return;
      }
      if (activeCommand) {
        if (activeCommand.name === 'UNDO') {
          if (activeCommand.step === 0) {
            if (!trimmed) {
              setActiveCommand(null);
              handleUndo(true);
              return;
            }
            const parts = trimmed.split(/\s+/);
            const sub = parts[0].toUpperCase().replace(/^[_.]*/, '');
            if ((sub === 'C' || sub === 'CONTROL') && parts.length === 1) {
              setActiveCommand({
                name: 'UNDO',
                step: 1,
                mode: 'CONTROL',
                prompt: 'UNDO CONTROL Enter an option [All/None/One] <All>:',
                options: [
                  { label: 'All', keyword: 'ALL' },
                  { label: 'None', keyword: 'NONE' },
                  { label: 'One', keyword: 'ONE' },
                ],
                points: [],
              });
              return;
            }
            if ((sub === 'A' || sub === 'AUTO') && parts.length === 1) {
              setActiveCommand({
                name: 'UNDO',
                step: 1,
                mode: 'AUTO',
                prompt: 'UNDO AUTO Enter mode [ON/OFF] <ON>:',
                options: [
                  { label: 'ON', keyword: 'ON' },
                  { label: 'OFF', keyword: 'OFF' },
                ],
                points: [],
              });
              return;
            }
            setActiveCommand(null);
            applyInteractiveUndoOption(parts[0], parts[1]);
            return;
          }
          if (activeCommand.step === 1) {
            const subMode = activeCommand.mode === 'AUTO' ? 'A' : 'C';
            setActiveCommand(null);
            applyInteractiveUndoOption(subMode, trimmed || (subMode === 'A' ? 'ON' : 'ALL'));
            return;
          }
        }
        // Skip transparent command interception on literal text-entry steps (TEXT content, LEADER text, ARCTEXT, GOTOURL)
        const isLiteralTextStep =
          (activeCommand.name === 'TEXT' && activeCommand.step === 1) ||
          (activeCommand.name === 'LEADER' && activeCommand.mode === 'TEXT') ||
          (activeCommand.name === 'ARCTEXT' && activeCommand.step === 0) ||
          (activeCommand.name === 'GOTOURL' && activeCommand.step === 0);
        if (!isLiteralTextStep && trimmed.startsWith("'")) {
          const tUp = trimmed.toUpperCase();
          const tCmd = isReservedDashLayerToken(tUp) ? '-LAYER' : resolveCommandName(trimmed, effectiveAliases);
          if (tCmd && TRANSPARENT_COMMANDS.has(tCmd)) {
            // Direct one-line language switch: `LANGUAGE de`, `LANG sv`, `LANGUAGE norsk`, etc.
      if (!activeCommand && trimmed) {
        const langMatch = trimmed.match(/^(?:LANGUAGE|LANG)\s+(.+)$/i);
        if (langMatch) {
          const parsed = tryParseAppLanguage(langMatch[1]);
          if (parsed) {
            handleSelectLanguage(parsed);
          } else {
            const codes = SUPPORTED_APP_LANGUAGES.map((c) => c.toUpperCase()).join(', ');
            appendLogs([
              trFmt(
                'LANGUAGE: Unknown language "{input}". Available: {codes}.',
                { input: langMatch[1].trim(), codes },
                uiLang,
              ),
            ]);
          }
          return;
        }
      }
      runCommandByName(trimmed, true);
            return;
          }
        }
        // Typing a command name while a pick tool (WIRECONNECT, ROOMTAG, PLACEBLOCK …) waits ends it cleanly and starts the new one
        const interruptCmd = resolveInterruptingCommand(activeCommand, trimmed, effectiveAliases);
        if (interruptCmd) {
          // A Preview command (Preview off) must not end the running tool: explain it and keep the tool.
          const interruptGate = getPreviewGateForCommand(interruptCmd, showPreviewFeatures);
          if (interruptGate) {
            showPreviewGateNotice(interruptCmd, trimmed, interruptGate);
            return;
          }
          if (!TRANSPARENT_COMMANDS.has(interruptCmd)) {
            if (activeCommand.name === 'COPY') finalizeCopyUndoSession();
            appendLogs([`${activeCommand.name}: Finished — starting ${interruptCmd}.`]);
            pendingWorkflowDoneRef.current = null;
            setActiveCommand(null);
          }
          // Direct one-line language switch: `LANGUAGE de`, `LANG sv`, `LANGUAGE norsk`, etc.
      if (!activeCommand && trimmed) {
        const langMatch = trimmed.match(/^(?:LANGUAGE|LANG)\s+(.+)$/i);
        if (langMatch) {
          const parsed = tryParseAppLanguage(langMatch[1]);
          if (parsed) {
            handleSelectLanguage(parsed);
          } else {
            const codes = SUPPORTED_APP_LANGUAGES.map((c) => c.toUpperCase()).join(', ');
            appendLogs([
              trFmt(
                'LANGUAGE: Unknown language "{input}". Available: {codes}.',
                { input: langMatch[1].trim(), codes },
                uiLang,
              ),
            ]);
          }
          return;
        }
      }
      runCommandByName(trimmed, true);
          return;
        }
        const pickTol = 10 / Math.max(doc.camera.zoom, MIN_CAMERA_ZOOM);
        const effectiveMeta: CommandPointMeta | undefined =
          inputMeta?.trackingAnchor !== undefined
            ? inputMeta
            : trackingAnchorRef.current
              ? { ...inputMeta, trackingAnchor: trackingAnchorRef.current }
              : inputMeta;
        const res = handleCommandInputInSpace(
          placementBefore ?? activeCommand,
          rawInput,
          doc,
          cursorWorldRef.current,
          pickTol,
          prevSelectionByTabRef.current.get(currentTab.tabId),
          effectiveMeta,
        );
        // A point typed where a panel or dialog asks for one (array center, block base point, MTEXT position) is
        // used exactly like a click there; Enter alone ends that pick like Esc (array-centrum-og-markering-01).
        if (res.uxPickPoint) {
          canvasPointRef.current?.(res.uxPickPoint, pickTol, { typedPoint: true });
          return;
        }
        if (res.uxPickEnd) {
          endUxPick(activeCommand.mode);
          return;
        }
        applyActionResult(res);
        // The running tool rejected a typed Preview command (Preview off): keep the tool and explain the command.
        if (res.nextState === activeCommand && res.logs?.some((l) => l.startsWith(`Invalid input "${trimmed}"`))) {
          const typedCmd = resolveCommandName(trimmed, effectiveAliases);
          const typedGate = typedCmd ? getPreviewGateForCommand(typedCmd, showPreviewFeatures) : null;
          if (typedCmd && typedGate) showPreviewGateNotice(typedCmd, trimmed, typedGate);
          else if (restoreOnRefusal && res.logs.some(isRestoreOnRefusalLine)) cliActions.current?.restore(trimmed);
        }
        return;
      }
      if (!trimmed) {
        if (lastCommandName) runCommandByName(lastCommandName, false, undefined, 'cli');
        return;
      }
      // Direct AutoLISP evaluation using persistent tab lispEnv & persistent undo metadata (NEVER replays earlier top-level side effects!)
      if (trimmed.startsWith('(')) {
        const hostHist: HostHistoryState = currentTab.beditSession
          ? {
              undoStack: currentTab.beditSession.undoStack,
              redoStack: currentTab.beditSession.redoStack,
              undoGroupStarts: currentTab.beditSession.undoGroupStarts,
              undoMarks: currentTab.beditSession.undoMarks,
              undoControl: currentTab.beditSession.undoControl,
              undoAuto: currentTab.beditSession.undoAuto,
            }
          : {
              undoStack: currentTab.undoStack,
              redoStack: currentTab.redoStack,
              undoGroupStarts: currentTab.undoGroupStarts,
              undoMarks: currentTab.undoMarks,
              undoControl: currentTab.undoControl,
              undoAuto: currentTab.undoAuto,
            };
        const res = runAutoLisp(trimmed, doc, currentTab.lispEnv, hostHist, { selection: selectedIds });
        if (res.error) {
          appendLogs([`> ${trimmed}`, `CAD LISP Error: ${res.error}`]);
          return;
        }
        const undoMeta = res.undoMetaMutated
          ? { undoGroupStarts: res.undoGroupStarts, undoMarks: res.undoMarks, undoControl: res.undoControl, undoAuto: res.undoAuto }
          : undefined;
        if (res.hostHistoryMutated && res.undoStack && res.redoStack) {
          applyScriptHistoryResult(res.doc, res.undoStack, res.redoStack, undoMeta);
        } else {
          if (res.doc !== doc) commitDocChange(() => res.doc, true, { preFinalized: true });
          if (undoMeta) updateUndoMeta(undoMeta);
        }
        mutateTab((tab) => {
          const nextCmds = { ...tab.lispCommands };
          for (const c of res.registeredCommands) nextCmds[c.toUpperCase()] = c;
          return {
            ...tab,
            lispCommands: nextCmds,
            lispEnv: res.env,
          };
        });
        appendLogs([`> ${trimmed}`, ...res.output, `=> ${res.formattedValue}`]);
        if (res.doc !== doc) {
          const exprDiff = diffDrawing(doc, res.doc);
          const exprTouched = [...exprDiff.created, ...exprDiff.changedIds];
          if (exprTouched.length) handleRevealEntities(res.doc, exprTouched);
          if (exprTouched.length || exprDiff.deleted > 0) stepConsoleAsideForResult();
        }
        const hostActions =
          res.requestedHostActions ?? (res.requestedActions ?? []).map((a) => ({ action: a, doc: res.doc, keepDirty: false }));
        for (const ha of hostActions) handleRunHostAction(ha.action, ha.doc, ha.keepDirty);
        return;
      }
      // Direct one-line language switch: `LANGUAGE de`, `LANG sv`, `LANGUAGE norsk`, etc.
      if (!activeCommand && trimmed) {
        const langMatch = trimmed.match(/^(?:LANGUAGE|LANG)\s+(.+)$/i);
        if (langMatch) {
          const parsed = tryParseAppLanguage(langMatch[1]);
          if (parsed) {
            handleSelectLanguage(parsed);
          } else {
            const codes = SUPPORTED_APP_LANGUAGES.map((c) => c.toUpperCase()).join(', ');
            appendLogs([
              trFmt(
                'LANGUAGE: Unknown language "{input}". Available: {codes}.',
                { input: langMatch[1].trim(), codes },
                uiLang,
              ),
            ]);
          }
          return;
        }
      }
      runCommandByName(trimmed, true);
    },
    [
      activeCommand,
      sheetView,
      currentTab.tabId,
      currentTab.beditSession,
      currentTab.undoStack,
      currentTab.redoStack,
      currentTab.undoGroupStarts,
      currentTab.undoMarks,
      currentTab.undoControl,
      currentTab.undoAuto,
      doc,
      applyActionResult,
      endUxPick,
      applyScriptHistoryResult,
      updateUndoMeta,
      applyInteractiveUndoOption,
      handleUndo,
      lastCommandName,
      runCommandByName,
      showPreviewFeatures,
      showPreviewGateNotice,
      currentTab.lispEnv,
      appendLogs,
      commitDocChange,
      mutateTab,
      handleRunHostAction,
      effectiveAliases,
      selectedIds,
      handleRevealEntities,
      stepConsoleAsideForResult,
      handleSelectLanguage,
      uiLang,
      followLogs,
    ],
  );

  /**
   * Text a person typed on the command line or in the field at the cursor (#252). A comma is read with the
   * "Comma on the command line" choice; the first 12,5 where one number is expected asks once. Scripts, LISP,
   * AI tools, option clicks and pasted text do not come through here and keep the AutoCAD x,y reading.
   */
  /** History lines saying how each comma was read, so a number never changes value unseen (#252). */
  const noteCommaReadings = useCallback(
    (readings: readonly CommaReading[], pointNoteWanted: boolean, isDirectDistance = false) => {
      const notes: string[] = [];
      for (const r of readings) {
        if (r.as === 'number') {
          if (isDirectDistance) {
            notes.push(formatDecimalDistanceNote(r.raw, r.value, uiLang, (k, v) => trFmt(k, v, uiLang)));
          } else {
            notes.push(trFmt('{v0} was read as the number {v1}.', { v0: r.raw, v1: String(Number(r.value.toPrecision(12))) }, uiLang));
          }
        } else if (r.as === 'point' && r.ambiguous && pointNoteWanted) {
          notes.push(trFmt('{v0} was read as the point {v1}. Type {v2} for the number.', { v0: r.raw, v1: formatCommaPoint(r.point), v2: r.raw.replace(',', '.') }, uiLang));
        }
      }
      if (notes.length) appendLogs(notes);
    },
    [appendLogs, uiLang],
  );
  const appendCommaRefusalLog = useCallback(
    (typed: string, reason?: 'separator-number-only' | 'separator-invalid-coord') => {
      if (reason === 'separator-invalid-coord' && (doc.settings.units === 'in' || doc.settings.units === 'ft') &&
          /['"′″]/.test(typed)) {
        appendLogs([trFmt('Cannot read {v0}. Try {v1} or {v2}.',
          { v0: typed, v1: `@16'-0",0`, v2: '@5/16",0' }, uiLang)]);
        return;
      }
      const hints = suggestCommaHintExamples(typed);
      if (reason === 'separator-number-only') {
        appendLogs([
          trFmt(
            'Desk2D expects one number here, not {v0}. Type a number with a dot (e.g. {v1}), or choose Decimal mark in Settings.',
            { v0: typed, v1: hints.number },
            uiLang,
          ),
        ]);
      } else if (reason === 'separator-invalid-coord') {
        appendLogs([
          trFmt(
            '{v0} is not a valid coordinate. Use a dot for decimals ({v1}) or a semicolon between x and y ({v2}).',
            { v0: typed, v1: hints.dotCoord, v2: hints.semicolon },
            uiLang,
          ),
        ]);
      } else {
        // 100,100, @10,5 or 95,5, 52,25 → show it with the semicolon; a longer comma list gets the plain example.
        appendLogs([
          trFmt(
            'With the decimal mark, {v0} is not used. For a point, type {v1} with a semicolon between x and y. @ and < work too, e.g. @10,5<45.',
            { v0: typed, v1: hints.semicolon },
            uiLang,
          ),
        ]);
      }
    },
    [appendLogs, uiLang, doc.settings.units],
  );
  const submitTypedInput = useCallback(
    (rawInput: string, inputMeta: CommandPointMeta | undefined, fromCursorField: boolean, chosen?: TypedCommaMode) => {
      const typed = rawInput.trim();
      const saved = chosen ?? commandComma;
      if (!activeCommand || !typed.includes(',') || isCommandTextStep(activeCommand, typed) || /^['(]/.test(typed)) {
        handleCliSubmit(rawInput, inputMeta, true);
        return;
      }
      // Dry run: what would the command do with the comma? The engine is pure, so nothing is applied here.
      const effectiveMeta: CommandPointMeta | undefined =
        inputMeta?.trackingAnchor !== undefined
          ? inputMeta
          : trackingAnchorRef.current
            ? { ...inputMeta, trackingAnchor: trackingAnchorRef.current }
            : inputMeta;
      const dryRun = (m: TypedCommaMode) => {
        try {
          const pickTol = 10 / Math.max(doc.camera.zoom, MIN_CAMERA_ZOOM);
          const run = withTypedCommaMode(m, () => handleCommandInputInSpace(
            activeCommand, rawInput, doc, cursorWorldRef.current, pickTol, prevSelectionByTabRef.current.get(currentTab.tabId), effectiveMeta,
          ));
          return { readings: run.readings, refused: (run.result.logs ?? []).some((l) => l.startsWith('Invalid input')) };
        } catch {
          return { readings: [] as CommaReading[], refused: false };
        }
      };
      const { trial: { readings: dry }, role, decision } = resolveCommandComma(activeCommand, saved, dryRun);
      const expectsNumber = role !== 'point';
      if (decision.kind === 'ask') {
        setCommaQuestion({ raw: typed, acceptsPoint: role === 'number-or-point', meta: effectiveMeta, fromCursorField });
        return;
      }
      if (decision.kind === 'refuse') {
        if (activeCommand.name === 'LENGTHEN') {
          setActiveCommand((cur) => (cur ? invalidateLengthenState(cur) : cur));
        }
        appendCommaRefusalLog(typed, decision.reason);
        cliActions.current?.restore(typed, true);
        return;
      }
      if (decision.asPoint) {
        // 1.5,2.5 / @10,5 where a point is asked: only a coordinate makes sense, so it is that point.
        const points = dry.filter((r): r is Extract<CommaReading, { as: 'point' }> => r.as === 'point');
        if (points.length) appendLogs(points.map((r) => trFmt('{v0} was read as the point {v1}.', { v0: r.raw, v1: formatCommaPoint(r.point) }, uiLang)));
        withTypedCommaMode('separator', () => handleCliSubmit(rawInput, inputMeta, true));
        return;
      }
      // Say how the comma was read before the command answers (the dry run read it the same way).
      noteCommaReadings(dry, expectsNumber || fromCursorField, !expectsNumber);
      withTypedCommaMode(decision.mode, () => handleCliSubmit(rawInput, inputMeta, true));
    },
    [activeCommand, commandComma, handleCliSubmit, doc, currentTab.tabId, noteCommaReadings, appendCommaRefusalLog, uiLang],
  );
  const handleTypedCliSubmit = useCallback(
    (rawInput: string, inputMeta?: CommandPointMeta, origin?: CommandBarSubmitOrigin) => {
      const pending = placeInstantKeyRef.current;
      if (pending && pending.after === activeCommand && rawInput && !origin?.pasted) {
        const { text, undo } = placementInput(pending, rawInput, word => isPlacementWord(pending.after, word, effectiveAliases));
        placeInstantKeyRef.current = null;
        if (undo.length) {
          retractPlacementKeys(undo);
          handleCliSubmit(text, inputMeta, true, undo[0].before);
        } else {
          submitTypedInput(text, inputMeta, false);
        }
        return text;
      }
      // "14 1/2,-1" / "6 3/4" typed with a space: Space ended the whole number immediately like Enter.
      // When the next typed input is a proper fraction, catch it before drawing, keep the text on the line
      // (Enter again uses it as typed), and show the short U / Ctrl+Z hint (broek-mellemrum-02).
      const spaceWhole = spaceWholeRef.current;
      spaceWholeRef.current = null;
      if (spaceWhole && spaceWhole.tabId === currentTab.tabId && !origin?.pasted) {
        const trimmedNext = rawInput.trim();
        const sameActiveCmd = Boolean(
          activeCommand && activeCommand.name === spaceWhole.command && !isCommandTextStep(activeCommand),
        );
        const commandEnded =
          !activeCommand &&
          Boolean(trimmedNext) &&
          !resolveCommandName(trimmedNext, effectiveAliases) &&
          !currentTab.lispCommands[trimmedNext.toUpperCase()];
        if (!spaceWhole.angle && isImperialUnits(doc.settings.units) && (sameActiveCmd || commandEnded)) {
          const useInCmdUndo = Boolean(sameActiveCmd && activeCommand?.options?.some((o) => o.keyword === 'U'));
          const hint = imperialSpaceSplitHint(spaceWhole.text, rawInput, doc.settings.units, useInCmdUndo);
          if (hint) {
            appendLogs([trFmt(hint.key, hint.params, uiLang)]);
            cliActions.current?.restore(trimmedNext);
            return;
          }
        } else if (sameActiveCmd) {
          const split = spaceSplitFraction(spaceWhole.text, rawInput, spaceWhole.angle ? null : doc.settings.units);
          if (split) {
            appendLogs([trFmt('{v0} was not used: a space ends the input like Enter, so {v1} was entered on its own. Type {v2} without a space. Ctrl+Z undoes a point that was placed.',
              { v0: split.rest, v1: split.whole, v2: split.suggestion }, uiLang)]);
            return;
          }
        }
      }
      if (origin?.space && !origin?.pasted && activeCommand && !isCommandTextStep(activeCommand)) {
        spaceWholeRef.current = {
          text: rawInput.trim(),
          command: activeCommand.name,
          angle: isAngleInputStep(activeCommand),
          tabId: currentTab.tabId,
        };
      }
      // Typed text, and a pasted single value such as 12,5 (also with a line break from a spreadsheet cell), use the choice.
      const pastedLength = (doc.settings.units === 'in' || doc.settings.units === 'ft') &&
        /['"′″]/.test(rawInput) && !/[\r\n]/.test(rawInput.trim());
      if (!origin?.pasted || isSinglePastedValue(rawInput) || pastedLength) { submitTypedInput(origin?.pasted ? rawInput.trim() : rawInput, inputMeta, false); return; }
      // A pasted command list is always read as x,y, whatever the choice (#252), and the history says so where one number was asked.
      const expectsNumber = Boolean(activeCommand) && !isCommandTextStep(activeCommand!, rawInput) && commandStepCommaRole(activeCommand) !== 'point';
      const { readings } = withTypedCommaMode('separator', () => handleCliSubmit(rawInput, inputMeta));
      noteCommaReadings(readings, expectsNumber);
    },
    [activeCommand, currentTab.tabId, currentTab.lispCommands, effectiveAliases, handleCliSubmit, retractPlacementKeys, submitTypedInput, noteCommaReadings, doc.settings.units, appendLogs, uiLang],
  );
  const handleTypedCanvasInput = useCallback(
    (rawInput: string, inputMeta?: CommandPointMeta) => {
      spaceWholeRef.current = null;
      submitTypedInput(rawInput, inputMeta, true);
    },
    [submitTypedInput],
  );
  const handleCursorCommaAsk = useCallback(
    (sampleRaw: string, acceptsPoint: boolean, onChosen: (mode: TypedCommaMode) => void) => {
      setCommaQuestion({ raw: sampleRaw, acceptsPoint, fromCursorField: true, onChosen });
    },
    [],
  );
  const handleCursorCommaLog = useCallback(
    (readings: readonly CommaReading[]) => {
      noteCommaReadings(readings, true);
    },
    [noteCommaReadings],
  );
  const handleCursorCommaRefuse = useCallback(
    (raw: string, reason?: 'separator-number-only' | 'separator-invalid-coord') => {
      appendCommaRefusalLog(raw, reason);
    },
    [appendCommaRefusalLog],
  );
  const handleCommaChoice = useCallback(
    (mode: TypedCommaMode) => {
      const q = commaQuestion;
      setCommaQuestion(null);
      handleUpdateCommandComma(mode);
      if (q?.onChosen) {
        q.onChosen(mode);
        return;
      }
      cliInputRef.current?.focus({ preventScroll: true });
      if (q) submitTypedInput(q.raw, q.meta, q.fromCursorField, mode);
    },
    [commaQuestion, handleUpdateCommandComma, submitTypedInput],
  );
  const handleCommaQuestionCancel = useCallback(() => {
    const q = commaQuestion;
    setCommaQuestion(null);
    if (q && !q.onChosen) cliActions.current?.restore(q.raw);
  }, [commaQuestion]);

  /** Values typed in the value box of the copy just placed, not yet confirmed with Enter (insert-feltvaerdier-01). */
  const placeFieldDraftRef = useRef<Record<string, string> | null>(null);
  const handleCanvasPoint = useCallback(
    (worldPt: Point2D, pickTol: number, pointMeta?: CommandPointMeta) => {
      spaceWholeRef.current = null;
      if (!activeCommand) return;
      if (activeCommand.name === 'UX_PICK') {
        if (activeCommand.mode === 'array-center') {
          setPickedArrayCenter((prev) => ({ x: worldPt.x, y: worldPt.y, seq: (prev?.seq ?? 0) + 1 }));
          setActiveCommand(null);
          appendLogs([`ARRAY: Polar center set to (${worldPt.x.toFixed(2)}, ${worldPt.y.toFixed(2)}).`]);
          return;
        }
        if (activeCommand.mode === 'array-path') {
          const hit = pickBestEntity(
            doc,
            worldPt,
            pickTol,
            (e) =>
              !selectedIds.has(e.id) &&
              (e.type === 'line' || e.type === 'polyline' || e.type === 'arc' || e.type === 'circle' || e.type === 'spline'),
          );
          if (!hit) {
            appendLogs(['ARRAYPATH: No curve at that point — click a line, polyline, arc, circle or spline.']);
            return;
          }
          setPickedArrayPathId({ id: hit.id, seq: Date.now() });
          setActiveCommand(null);
          appendLogs([`ARRAYPATH: Selected ${hit.type.toUpperCase()} on layer ${hit.layer} as path curve.`]);
          return;
        }
        if (activeCommand.mode === 'block-base') {
          const blockBaseAt = dialogPointFromWorld(worldPt, doc.ucs);
          setBlockCreateDraft((prev) => ({
            name: prev?.name ?? '',
            desc: prev?.desc ?? '',
            bx: blockBaseAt.x,
            by: blockBaseAt.y,
            explicitBase: true,
            convert: prev?.convert ?? true,
          }));
          setActiveCommand(null);
          openModal('block');
          appendLogs([`BLOCK: Base point set to (${worldPt.x.toFixed(2)}, ${worldPt.y.toFixed(2)}).`]);
          return;
        }
        if (activeCommand.mode === 'mtext-point') {
          // On a sheet the point is in paper mm (no UCS), and the text is 3.5 mm high unless the dialog said otherwise.
          const onSheet = doc.activeSpace !== 'model';
          if (onSheet && !activePaperLayout(doc)) {
            setActiveCommand(null);
            rejectModelCommandInPaperSpace('MTEXT');
            return;
          }
          const mtextAt = onSheet ? worldPt : dialogPointFromWorld(worldPt, doc.ucs);
          setMtextDraft((prev) => ({
            explicitHeight: prev?.explicitHeight,
            text: prev?.text ?? '',
            px: Number(mtextAt.x.toFixed(3)),
            py: Number(mtextAt.y.toFixed(3)),
            ...(prev?.height !== undefined ? { height: prev.height } : {}),
            ...(prev?.width !== undefined ? { width: prev.width } : {}),
            ...(prev?.rot !== undefined ? { rot: prev.rot } : {}),
          }));
          setActiveCommand(null);
          openModal('mtext');
          appendLogs([`MTEXT: Placement point set to (${worldPt.x.toFixed(2)}, ${worldPt.y.toFixed(2)}).`]);
          return;
        }
        if (activeCommand.mode === 'plot-window') {
          if (activeCommand.points.length === 0) {
            setActiveCommand({
              ...activeCommand,
              step: 1,
              points: [worldPt],
              basePoint: worldPt,
              stepUndoStack: [{ prevState: activeCommand, undoLog: 'PLOT: First corner cleared.' }],
              prompt: trUi('PLOT WINDOW: Click opposite corner (Esc to cancel):', uiLang),
            });
            return;
          }
          const first = activeCommand.points[0];
          const minX = Math.min(first.x, worldPt.x);
          const maxX = Math.max(first.x, worldPt.x);
          const minY = Math.min(first.y, worldPt.y);
          const maxY = Math.max(first.y, worldPt.y);
          if (maxX - minX <= 1e-6 || maxY - minY <= 1e-6) {
            appendLogs(['PLOT WINDOW: Opposite corner must form a non-empty rectangle — click another corner.']);
            return;
          }
          const ret = plotWindowReturnRef.current;
          plotWindowReturnRef.current = null;
          setPendingPlotWindow({ tabId: currentTab.tabId, box: { minX, minY, maxX, maxY } });
          setActiveCommand(null);
          if (ret && ret.returnSpace !== 'model') restorePlotSpaceRef.current?.(ret.returnSpace);
          openModal('plot', ret?.returnDialogTab);
          appendLogs([`PLOT WINDOW: Area set (${(maxX - minX).toFixed(2)} × ${(maxY - minY).toFixed(2)} ${doc.settings.units}).`]);
          return;
        }
      }
      setCommandOutcome((prev) => outcomeAfterCanvasClick(prev));
      // insert-feltvaerdier-01: values typed in the box of the last copy (not yet confirmed with Enter) go to that copy
      // before the click places the next one.
      const draft = placeFieldDraftRef.current;
      placeFieldDraftRef.current = null;
      if (draft && activeCommand.name === 'PLACEBLOCK' && activeCommand.mode === PLACEBLOCK_FIELD_VALUES) {
        const typed = applyPlaceBlockFieldValues(activeCommand, draft);
        applyActionResult(resultInSpace(doc, 'PLACEBLOCK', typed));
        if (typed.nextState) applyActionResult(handleCommandPointInSpace(typed.nextState, worldPt, doc, pickTol, pointMeta));
        return;
      }
      const placement = discardPlacementDraft() ?? activeCommand;
      const res = handleCommandPointInSpace(placement, worldPt, doc, pickTol, pointMeta);
      applyActionResult(res);
    },
    [activeCommand, doc, selectedIds, applyActionResult, appendLogs, openModal, discardPlacementDraft],
  );
  canvasPointRef.current = handleCanvasPoint;
  restorePlotSpaceRef.current = (space: string) => commitDocChange((d) => ({ ...d, activeSpace: space }), false);

  /** The value box at a new copy: Enter writes the values to that copy (same undo step) and to the next copies. */
  const handlePlaceFieldValues = useCallback(
    (values: Record<string, string>, stopAsking: boolean) => {
      placeFieldDraftRef.current = null;
      if (!activeCommand || activeCommand.name !== 'PLACEBLOCK') return;
      applyActionResult(resultInSpace(doc, 'PLACEBLOCK', applyPlaceBlockFieldValues(activeCommand, values, stopAsking)));
      if (stopAsking) writeAskEachCopy(false);
    },
    [activeCommand, applyActionResult, doc],
  );
  const handlePlaceFieldDraft = useCallback((values: Record<string, string> | null) => {
    placeFieldDraftRef.current = values;
  }, []);

  // Review Trace switched (banner Exit, Trace dialog Draw On / Exit / hide / delete) in the same tab: an unfinished
  // drawing command must not carry on into the other target (e.g. a LINE started on the comment layer).
  const traceKeyRef = useRef(`${currentTab?.tabId}|${doc.activeTraceId ?? ''}`);
  useEffect(() => {
    const key = `${currentTab?.tabId}|${doc.activeTraceId ?? ''}`;
    const prev = traceKeyRef.current;
    traceKeyRef.current = key;
    if (prev === key || prev.split('|')[0] !== key.split('|')[0]) return;
    if (!activeCommand || activeCommand.name === 'TRACE') return;
    if (activeCommand.name === 'BLOCK_PICK') setBlockCreateDraft(null);
    pendingWorkflowDoneRef.current = null;
    setActiveCommand(null);
    setSuspendedStack([]);
    appendLogs([`*Cancel* ${activeCommand.name} — the review trace changed, so the unfinished command was ended.`]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTab?.tabId, doc.activeTraceId]);

  /** Palette Done / close / next tool: ends PLACEBLOCK from any of its prompts (stamping, Angle…, Scale…). */
  const finishPlaceBlock = useCallback(
    (suffix = '') => {
      // A transparent 'ZW/'PAN may be running on top of a suspended PLACEBLOCK: drop that too,
      // so stamping never resumes behind a closed palette when the zoom ends.
      const suspendedIdx = suspendedStack.findIndex((s) => s.name === 'PLACEBLOCK');
      if (pendingWorkflowDoneRef.current?.cmdName === 'PLACEBLOCK') {
        pendingWorkflowDoneRef.current = null;
      }
      if (activeCommand?.name !== 'PLACEBLOCK') {
        if (suspendedIdx < 0) return;
        const placed = suspendedStack[suspendedIdx];
        setSuspendedStack((st) => st.filter((s) => s.name !== 'PLACEBLOCK'));
        appendLogs([`PLACEBLOCK: Done (${placed.step} placed)${suffix}.`]);
        return;
      }
      appendLogs([`PLACEBLOCK: Done (${activeCommand.step} placed)${suffix}.`]);
      setActiveCommand(null);
      if (suspendedIdx >= 0) setSuspendedStack((st) => st.filter((s) => s.name !== 'PLACEBLOCK'));
      setSelectedIds(new Set());
    },
    [activeCommand, suspendedStack, appendLogs, setSelectedIds],
  );

  // Freehand drag strokes (SKETCH): world points + world units per screen pixel.
  const handleCanvasStroke = useCallback(
    (strokePts: Point2D[], pixelSize: number) => {
      if (!activeCommand) return;
      const res = handleCommandStroke(activeCommand, strokePts, doc, pixelSize);
      if (res) applyActionResult(res);
    },
    [activeCommand, doc, applyActionResult],
  );

  const handleCancel = useCallback(() => {
    setCancelToken((n) => n + 1);
    clearCliHint();
    clearRibbonHighlight();
    if (windowClosePrompt) {
      void windowCloseControllerRef.current?.handleStay();
      return;
    }
    if (closeConfirmState) {
      setCloseConfirmState(null);
      return;
    }
    // A docked parametric panel stays open while Escape cancels the command picked beside it.
    if (dialog && !((dialog === 'parameters' || dialog === 'constraints') && activeCommand)) {
      if (dialog === 'block') setBlockCreateDraft(null);
      if (dialog === 'mtext') {
        setMtextDraft(null);
        clearDialogDraft('MTEXT');
      }
      setDialog(null);
      setDialogTab(undefined);
      setRenameTabId(null);
      return;
    }
    setCommandOutcome((prev) => outcomeAfterEscape(prev));
    if (activeCommand) {
      if (activeCommand.name === 'UX_PICK') {
        endUxPick(activeCommand.mode);
        return;
      }
      if (activeCommand.name === 'BLOCK_PICK') {
        setBlockCreateDraft(null);
      }
      if (activeCommand.name === 'UNFOLD') {
        setActiveCommand(null);
        openModal('unfold');
        return;
      }
      // Esc while picking a remnant from the Nesting Studio: back to the Studio with its settings.
      if (activeCommand.name === NEST_REMNANT_CMD && activeCommand.pendingText === NEST_REMNANT_FROM_DIALOG) {
        setActiveCommand(null);
        openModal('nesting', 'resume');
        appendLogs(['NESTREMNANT: Cancelled — back to the Nesting Studio.']);
        return;
      }
      // Esc while placing a dialog's object: back to that dialog with its values (nothing is placed).
      if (activeCommand.name === PLACE_ENTITIES_CMD && activeCommand.placeReturn) {
        const back = cancelPlaceEntities(activeCommand);
        pendingWorkflowDoneRef.current = null;
        setActiveCommand(null);
        if (back.openDialog && back.openDialog !== 'layers') openDialog(back.openDialog, back.dialogTab);
        appendLogs(back.logs ?? []);
        return;
      }
      if (suspendedStack.length > 0) {
        const resumed = suspendedStack[suspendedStack.length - 1];
        setSuspendedStack((prev) => prev.slice(0, -1));
        setActiveCommand(resumed);
        appendLogs([`*Cancel transparent ${activeCommand.name}* — Resuming ${resumed.name}: ${resumed.prompt}`]);
      } else if (activeCommand.name === 'PLINE' && (activeCommand.polyVerts?.length ?? 0) >= 2) {
        // Match LINE & AutoCAD ergonomics: Esc finishes an in-progress polyline keeping all drawn segments
        // instead of silently discarding work (Ctrl+Z can still undo the created polyline cleanly).
        pendingWorkflowDoneRef.current = null;
        const finished = handleCommandInputInSpace(activeCommand, '', doc, null, 0);
        applyActionResult(finished);
        setSelectedIds(new Set());
      } else {
        if (activeCommand.name === 'COPY') finalizeCopyUndoSession();
        pendingWorkflowDoneRef.current = null;
        setActiveCommand(null);
        // Release the Radius target so the next line pick cannot silently become a two-object distance.
        const cancelRadius = activeCommand.name === 'DCRADIUS' && activeCommand.mode === 'VALUE' &&
          selectedIds.size === 1 && selectedIds.has(activeCommand.entityIds?.[0] ?? '');
        if (cancelRadius || (selectedIds.size && ['ERASE', 'COPY', 'OFFSET', 'EXPLODE', 'PLACEBLOCK', 'LINE', 'PLINE', 'CIRCLE', 'RECTANG', 'SLOT', 'CENTERMARK', 'STRETCH', 'MSTRETCH', 'ISOLATEOBJECTS', 'HIDEOBJECTS', 'ISOLINK'].includes(activeCommand.name))) {
          setSelectedIds(new Set());
        }
        const back = sheetCommandCancelResult(activeCommand);
        if (back) commitDocChange(back.docPatch, false);
        const doneSummary = commandEscapeSummary(activeCommand);
        appendLogs(
          back
            ? ['*Cancel*', back.log]
            : [doneSummary ?? '*Cancel*'],
        );
      }
    } else if (toolPanel?.id === 'array') {
      closeToolPanel();
    } else if (uxOverlayRef.current?.gapFor?.command === 'HATCHLEAKS') {
      setUxOverlay(withoutGapMarks);
      setCommandOutcome((prev) => (prev?.cmd === 'HATCHLEAKS' ? null : prev));
    } else if (selectedIds.size > 0) {
      setSelectedIds(new Set());
    } else if (symbolPaletteOpen) {
      // Next Esc after stamping (nothing selected) closes the Symbol Library palette
      setSymbolPaletteOpen(false);
    } else if (academyDockOpenRef.current && !academyCollapsedRef.current && academyViewRef.current !== 'always') {
      // Nothing left to cancel: the next Esc folds the open Academy panel to its strip (B3). It never turns Academy
      // Mode off from the drawing, so a stray Esc cannot make it disappear (User Test F-061 R1-2); ✕, or Esc inside
      // the panel, closes it. In "Always" the panel stays open.
      toggleAcademyCollapsed();
    } else if (cliHistoryExpanded) {
      setCliHistoryExpanded(false);
    }
    // The file card is not closed by an Esc meant for the drawing (bank-f-047 N2): it has its own Close, and Esc
    // works when the focus is on the card.
  }, [windowClosePrompt, closeConfirmState, dialog, activeCommand, suspendedStack, doc, applyActionResult, toolPanel?.id, closeToolPanel, selectedIds, cliHistoryExpanded, setSelectedIds, appendLogs, symbolPaletteOpen, openModal, endUxPick, commitDocChange, toggleAcademyCollapsed]);

  // Esc (key, also from the command line): after the first FILLET/CHAMFER pick it only undoes that pick, and the
  // next Esc leaves the tool (bank-f-049 #5). The ✕ still ends the command at once.
  const handleEscapeKey = useCallback(() => {
    spaceWholeRef.current = null;
    const dialogFirst = windowClosePrompt || closeConfirmState || (dialog && !((dialog === 'parameters' || dialog === 'constraints') && activeCommand));
    if (!dialogFirst && sheetView?.vp) { sheetView.leave(); return; }
    if (!dialogFirst) discardPlacementDraft();
    const back = !dialogFirst && suspendedStack.length === 0 ? escapeFirstPick(activeCommand, doc) : null;
    if (!back) {
      handleCancel();
      return;
    }
    setCancelToken((n) => n + 1);
    clearCliHint();
    clearRibbonHighlight();
    setActiveCommand(back);
    if (back.notice) appendLogs([back.notice]);
  }, [sheetView, windowClosePrompt, closeConfirmState, dialog, activeCommand, suspendedStack.length, doc, handleCancel, appendLogs, discardPlacementDraft]);

  const handleEraseSelected = useCallback(() => {
    if (activeCommand || selectedIds.size === 0) return;
    if (doc.activeSpace !== 'model') {
      // The Delete key on objects of a layout sheet erases them from that sheet only (locked layers stay; Ctrl+Z undoes).
      if (runsOnSheet(doc, 'ERASE')) {
        appendLogs(['> ERASE']);
        applyActionResult(startCommandInSpace('ERASE', doc, selectedIds));
      }
      return;
    }
    if (doc.activeTraceId) {
      appendLogs(['TRACE mode active: base drawing is protected (read-only). Exit Trace to erase base geometry.']);
      return;
    }
    const split = splitLocked(doc, selectedIds);
    const erased = split.editable;
    if (erased.length === 0) {
      // The Delete key on objects that are all on locked layers says so (laast-lag-besked-01), never nothing.
      if (split.locked.length > 0) showLockedRefusal('ERASE', split);
      return;
    }
    const rm = new Set(erased.map((e) => e.id));
    const erasedClones = erased.map((e) => cloneEntity(e));
    const erasedCons = (doc.constraints ?? []).filter((c) => c.entityIds.some((id) => rm.has(id)));
    const buffer = nextEraseBuffer(doc, null, { erasedEntities: erasedClones, erasedConstraints: erasedCons });
    mutateTab((tab) => withEraseBuffer(tab, buffer));
    commitDocChange(
      (d) => pruneOrphanedConstraints({ ...d, entities: d.entities.filter((e) => !rm.has(e.id)) }),
      true,
      { allowBlockFieldRemoval: true, undoLabel: 'Erase' },
    );
    setSelectedIds(new Set());
    appendLogs([
      ...(split.locked.length > 0 ? [lockedSkippedLine('ERASE', split.locked.length)] : []),
      `ERASE: Deleted ${rm.size} ${rm.size === 1 ? 'object' : 'objects'}. (Type OOPS to restore.)`,
    ]);
  }, [activeCommand, doc, selectedIds, mutateTab, commitDocChange, setSelectedIds, appendLogs, showLockedRefusal, applyActionResult]);

  const handleUpdateConstraint = useCallback(
    (
      constraintId: string,
      patch: { expression?: string; targetValue?: number; parameterName?: string },
    ): boolean | string => {
      if (currentTab.beditSession) {
        const msg = (trBi("Parametric constraints are not available inside Block Editor (BEDIT).", "Bindinger er ikke tilgængelige i blok-editoren (BEDIT).", uiLang));
        appendLogs([`CONSTRAINT: ${msg}`]);
        return msg;
      }
      if (doc.activeTraceId) {
        const msg = paramMsg('pickTrace', undefined, uiLang);
        appendLogs([`CONSTRAINT: ${msg}`]);
        return msg;
      }
      const existing = (doc.constraints ?? []).find((c) => c.id === constraintId);
      if (!existing) return false;
      const expr = patch.expression?.trim();
      const kindLabel = constraintKindName(existing.kind, uiLang);
      if (expr !== undefined) {
        const paramVals = resolveParameters(doc.parameters ?? []).values;
        const evalVal = evalParamExpr(expr, paramVals);
        if (evalVal === null || !Number.isFinite(evalVal)) {
          const names = Object.keys(paramVals);
          const known = names.length > 0 ? paramMsg('knownVars', { list: names.join(', ') }, uiLang) : '';
          const msg = paramMsg('badFormula', { expr, known }, uiLang);
          appendLogs([`CONSTRAINT: ${msg}`]);
          return msg;
        }
        if (dimensionValueMustBePositive(existing.kind) && evalVal <= 0) {
          const what = Number.isFinite(Number(expr)) ? kindLabel : `${kindLabel} (${expr})`;
          const msg = paramMsg('mustBePositive', { what, v: Number(evalVal.toFixed(6)) }, uiLang);
          appendLogs([`CONSTRAINT: ${msg}`]);
          return msg;
        }
      }
      // A dimensional value uses the same corner plan as placing it (dc-maal-hjoerner-01): ends that meet keep meeting,
      // and a value that would pull a corner apart or a radius that does not fit changes nothing and says why.
      if (existing.category === 'dimensional') {
        const kept = updateRuleKeepingCorners(doc, constraintId, patch, uiLang);
        if (!kept.ok) {
          appendLogs([`CONSTRAINT: ${kept.message}`]);
          if (kept.reason === 'failed') {
            const storedPatch: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(patch)) storedPatch[k] = v === undefined ? null : v;
            const resolve = conflictResolveState(kindLabel, doc, { update: { id: constraintId, patch: storedPatch } }, kept.removableIds);
            const cur = activeCommandRef.current;
            if (resolve && (!cur || cur.name === 'CONSTRAINT_RESOLVE')) setActiveCommand(resolve);
          }
          return kept.message;
        }
        commitDocChange(
          (d) => {
            if (d === doc) return kept.doc;
            const again = updateRuleKeepingCorners(d, constraintId, patch, uiLang);
            return again.ok ? again.doc : d;
          },
          true,
          {
            skipConstraintSolve: true,
            undoLabel: 'Constraints',
            onOutcome: (applied) => {
              if (applied) {
                appendLogs([
                  `CONSTRAINT: ${paramMsg('valueUpdated', { what: kindLabel, v: patch.expression ?? patch.targetValue ?? '' }, uiLang)}`,
                  ...(kept.note ? [kept.note] : []),
                ]);
              }
            },
          },
        );
        setActiveCommand((cur) => (cur?.name === 'CONSTRAINT_RESOLVE' ? null : cur));
        return true;
      }
      // Validate synchronously against current doc so solver conflicts immediately return `false` and keep the badge editor open!
      const prepare = (d: CadDocument, target: ParametricConstraint) => {
        const updated = { ...target, ...patch };
        const trial = { ...d, constraints: (d.constraints ?? []).map((c) => c.id === constraintId ? updated : c) };
        const solved = solveConstraintsSafe(trial, {
          scopeEntityIds: new Set(target.entityIds),
          minimalChange: anchorsForConstraints([updated], trial.entities),
        });
        return { trial, solved };
      };
      const { trial: preTrial, solved: preSolved } = prepare(doc, existing);
      if (preSolved.rolledBack) {
        // Same plain-language explanation and one-click fix as the DC commands ("Remove … & apply" / new value).
        const explained = explainConstraintFailure(preTrial, [constraintId], uiLang);
        const msg = explained.message || preSolved.warning || paramMsg('unstable', undefined, uiLang);
        appendLogs([`CONSTRAINT: ${msg}`]);
        // Offer the one-click fix on the command line — but never interrupt another running command. `null` marks keys
        // to clear (an old variable label), which survive the JSON round trip unlike `undefined`.
        const storedPatch: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(patch)) storedPatch[k] = v === undefined ? null : v;
        const resolve = conflictResolveState(kindLabel, doc, { update: { id: constraintId, patch: storedPatch } }, explained.removableIds);
        const cur = activeCommandRef.current;
        if (resolve && (!cur || cur.name === 'CONSTRAINT_RESOLVE')) setActiveCommand(resolve);
        return msg;
      }
      let warningMsg: string | null = null;
      commitDocChange(
        (d) => {
          const target = (d.constraints ?? []).find((c) => c.id === constraintId);
          if (!target) return d;
          const solved = d === doc ? preSolved : prepare(d, target).solved;
          if (solved.rolledBack) {
            warningMsg = solved.warning ?? `${paramMsg('unstable', undefined, uiLang)} ${paramMsg('rolledBack', undefined, uiLang)}`;
            return d;
          }
          return solved.doc;
        },
        true,
        {
          skipConstraintSolve: true,
          undoLabel: 'Constraints',
          onOutcome: (applied) => {
            if (warningMsg) appendLogs([`CONSTRAINT: ${warningMsg}`]);
            else if (applied) {
              appendLogs([`CONSTRAINT: ${paramMsg('valueUpdated', { what: kindLabel, v: patch.expression ?? patch.targetValue ?? '' }, uiLang)}`]);
            }
          },
        },
      );
      // The value now works: a fix offered earlier for the old value is stale.
      setActiveCommand((cur) => (cur?.name === 'CONSTRAINT_RESOLVE' ? null : cur));
      return true;
    },
    [currentTab.beditSession, doc, commitDocChange, appendLogs, uiLang],
  );

  // dobbeltklik-redigerer-01: a double-click on a text, dimension, leader, table or block field opens the edit it already
  // has. Properties gets the cursor in the field (opened if closed); a text in a block opens ATTEDIT on that field. Only
  // the double-clicked object stays selected. A locked layer says so and nothing gets the cursor.
  const handleDoubleClickEdit = useCallback(
    (id: string, at: Point2D, tol: number): boolean => {
      const space = doc.activeSpace === 'model' ? doc.entities : (doc.layouts?.find((l) => l.id === doc.activeSpace)?.paperEntities ?? []);
      const entity = space.find((e) => e.id === id);
      const edit = entity ? doubleClickEditFor(entity, doc, at, tol) : null;
      if (!edit) return false;
      if (edit.kind === 'blockText' && !currentTab.beditSession && !doc.activeTraceId) {
        // A text of the block itself (a customer's title block): the Block Editor on that block, with that text to edit.
        handleEnterBedit(edit.blockName, edit.entityId);
        return true;
      }
      setSelectedIds(new Set([id]));
      if (edit.kind === 'blockText') return true;
      if (edit.kind === 'locked') {
        if (entity) showLockedRefusal('', splitLocked(doc, [entity]));
        return true;
      }
      if (edit.kind === 'attribute') {
        openModal('attributes', `values:${edit.key}`);
        return true;
      }
      setShowPropsPanel(true);
      if (edit.kind === 'cell') setActiveTableCell({ entityId: id, row: edit.row, col: edit.col });
      setPropsEditFocus({ id, edit, nonce: Date.now() });
      return true;
    },
    [doc, currentTab.beditSession, setSelectedIds, appendLogs, openModal, showLockedRefusal, handleEnterBedit],
  );

  // A double-click on Desk2D's own title block on a sheet: Page Setup (PAGESETUP) with the title ready to type.
  const handleEditTitleBlock = useCallback(() => {
    appendLogs(['> PAGESETUP']);
    applyActionResult({ ...startCommand('PAGESETUP', doc, new Set()), dialogTab: 'page:title' });
  }, [doc, appendLogs, applyActionResult]);
  useEffect(() => {
    setActiveTableCell((prev) => (prev && selectedIds.has(prev.entityId) ? prev : null));
  }, [selectedIds]);

  // Jump straight to a table cell (from the on-canvas error callout or the PDF pre-export check):
  // switches to its space if needed, zooms to the table, selects it, and focuses the cell in Properties (no new dialog).
  const handleFocusTableCell = useCallback(
    (entityId: string, row: number, col: number, space?: 'model' | string, zoomToTable = false) => {
      if (space && doc.activeSpace !== space) {
        commitDocChange((d) => ({ ...d, activeSpace: space }), false);
      }
      const targetSpace = space ?? doc.activeSpace;
      const list = targetSpace === 'model' ? doc.entities : (doc.layouts?.find((l) => l.id === targetSpace)?.paperEntities ?? []);
      const tbl = list.find((e) => e.id === entityId);
      if (zoomToTable && tbl && targetSpace === 'model') {
        const bb = entityBBoxForReveal(tbl, doc);
        if (isBBoxValid(bb)) {
          const w = Math.max(40, bb.maxX - bb.minX);
          const h = Math.max(40, bb.maxY - bb.minY);
          // Leave extra room on the left so the open Properties dock never covers column 1 of the table.
          handleZoomWindow({ x: bb.minX - w * 0.6, y: bb.minY - h * 0.35 }, { x: bb.maxX + w * 0.25, y: bb.maxY + h * 0.3 });
        }
      }
      setSelectedIds(new Set([entityId]));
      setShowPropsPanel(true);
      setActiveTableCell({ entityId, row, col });
      setPropsEditFocus({ id: entityId, edit: { kind: 'cell', row, col }, nonce: Date.now() });
    },
    [doc, commitDocChange, handleZoomWindow, setSelectedIds],
  );

  // SKETCHDIM: a value typed into a double-clicked dimension. A driving one updates its rule (same path, conflict help
  // and Undo as a badge edit); a driven or ordinary edge dimension becomes driving when the value can apply.
  const handleSketchDimValue = useCallback(
    (dimId: string, expression: string): boolean | string | { message: string; blockers?: string[] } => {
      // 12,5 and 12.5 both work (the same number rule as the command line); the rule stores the normalized text.
      const expr = normalizeSketchExpression(expression.trim());
      const link = sketchDimensionConstraint(doc, dimId);
      if (link) {
        // A conflict stays in the value box: it names and outlines the rule in the way and offers Make driven.
        const tried = currentTab.beditSession ? null : trySketchDimensionValue(doc, dimId, expr, uiLang);
        if (tried?.status === 'failed') {
          const msg = tried.message ?? paramMsg('dcBadOrConflict', undefined, uiLang);
          appendLogs([paramMsg('sdFailed', { msg }, uiLang)]);
          return tried.conflict ? { message: msg, blockers: tried.removableIds } : msg;
        }
        if (tried) {
          // The same solve as placing it, so ends that meet keep meeting (skitsemaal-hjoerne-01). One Undo step.
          commitDocChange(
            (d) => {
              const res = d === doc ? tried : trySketchDimensionValue(d, dimId, expr, uiLang);
              return res.status === 'failed' ? d : res.doc;
            },
            true,
            { skipConstraintSolve: true, undoLabel: 'Sketch Dimension' },
          );
          appendLogs([`CONSTRAINT: ${paramMsg('valueUpdated', { what: constraintKindName(link.kind, uiLang), v: expr }, uiLang)}`, ...(tried.message ? [tried.message] : [])]);
          setActiveCommand((cur) => (cur?.name === 'CONSTRAINT_RESOLVE' ? null : cur));
          return true;
        }
        const num = Number(expr);
        const res = handleUpdateConstraint(link.id, {
          expression: expr,
          targetValue: Number.isFinite(num) ? num : undefined,
          parameterName: undefined,
        });
        return res === true ? true : typeof res === 'string' ? res : paramMsg('dcBadOrConflict', undefined, uiLang);
      }
      if (currentTab.beditSession) {
        return trBi("Parametric constraints are not available inside Block Editor (BEDIT).", "Bindinger er ikke tilgængelige i blok-editoren (BEDIT).", uiLang);
      }
      if (doc.activeTraceId) return paramMsg('pickTrace', undefined, uiLang);
      const trial = makeDimensionDriving(doc, dimId, expr, uiLang);
      if (trial.status === 'failed') {
        const msg = trial.message ?? paramMsg('dcBadOrConflict', undefined, uiLang);
        appendLogs([paramMsg('sdFailed', { msg }, uiLang)]);
        return trial.conflict ? { message: msg, blockers: trial.removableIds } : msg;
      }
      commitDocChange(
        (d) => {
          const res = makeDimensionDriving(d, dimId, expr, uiLang);
          return res.status === 'failed' ? d : res.doc;
        },
        true,
        { skipConstraintSolve: true, undoLabel: 'Sketch Dimension' },
      );
      const made = sketchDimensionConstraint(trial.doc, dimId);
      appendLogs([
        paramMsg('sdMadeDriving', { what: made ? constraintKindName(made.kind, uiLang) : '', v: expr }, uiLang),
        ...(trial.message ? [trial.message] : []),
      ]);
      return true;
    },
    [currentTab.beditSession, doc, commitDocChange, appendLogs, uiLang, handleUpdateConstraint],
  );

  // SKETCHDIM: keep a dimension as a driven one (in parentheses) — offered in the value box on a conflict.
  const handleSketchDimMakeDriven = useCallback(
    (dimId: string) => {
      commitDocChange((d) => makeDimensionDriven(d, dimId), true, { skipConstraintSolve: true, undoLabel: 'Sketch Dimension' });
      appendLogs([paramMsg('sdMadeDriven', undefined, uiLang)]);
    },
    [commitDocChange, appendLogs, uiLang],
  );

  const handleDeleteConstraint = useCallback(
    (constraintId: string) => {
      if (currentTab.beditSession) {
        appendLogs([`CONSTRAINT: ${(trBi("Parametric constraints are not available inside Block Editor (BEDIT).", "Bindinger er ikke tilgængelige i blok-editoren (BEDIT).", uiLang))}`]);
        return;
      }
      if (doc.activeTraceId) {
        appendLogs([`CONSTRAINT: ${paramMsg('pickTrace', undefined, uiLang)}`]);
        return;
      }
      const removed = (doc.constraints ?? []).find((c) => c.id === constraintId);
      commitDocChange(
        (d) => ({
          ...d,
          constraints: (d.constraints ?? []).filter((c) => c.id !== constraintId),
        }),
        true,
        // Removing a rule never needs a solve: nothing moves (same as the × in the Parameters panel).
        { skipConstraintSolve: true, undoLabel: 'Constraints' },
      );
      appendLogs([`CONSTRAINT: ${paramMsg('removedOne', { what: removed ? describeConstraint(removed, doc, uiLang) : '?' }, uiLang)}`]);
    },
    [currentTab.beditSession, doc, commitDocChange, appendLogs, uiLang],
  );

  const handleQuickApplyConstraint = useCallback(
    (category: 'geometric' | 'dimensional', kind: ConstraintKind, entityIds: string[], expression?: string): boolean | string => {
      // A string result is shown next to the value box; plain `false` means "conflict — see the command line".
      const fail = (msg: string) => {
        appendLogs([`CONSTRAINT: ${msg}`]);
        return msg;
      };
      if (currentTab.beditSession) {
        return fail(trBi("Parametric constraints are not available inside Block Editor (BEDIT).", "Bindinger er ikke tilgængelige i blok-editoren (BEDIT).", uiLang));
      }
      if (doc.activeTraceId) return fail(paramMsg('pickTrace', undefined, uiLang));
      const num = expression !== undefined ? Number(expression) : undefined;
      const isPlainNum = num !== undefined && Number.isFinite(num);
      let angleReference: ParametricConstraint['angleReference'];
      if (category === 'dimensional' && expression !== undefined) {
        const paramVals = resolveParameters(doc.parameters ?? []).values;
        const evalVal = evalParamExpr(expression.trim(), paramVals);
        if (evalVal === null || !Number.isFinite(evalVal)) {
          return fail(paramMsg('badFormula', { expr: expression.trim(), known: '' }, uiLang));
        }
        if (dimensionValueMustBePositive(kind) && evalVal <= 0) {
          const exprText = expression.trim();
          const what = Number.isFinite(Number(exprText)) ? constraintKindName(kind, uiLang) : `${constraintKindName(kind, uiLang)} (${exprText})`;
          return fail(paramMsg('mustBePositive', { what, v: Number(evalVal.toFixed(6)) }, uiLang));
        }
        if (kind === 'angle') {
          const picked = entityIds.flatMap((id) => doc.entities.find((e) => e.id === id) ?? []);
          angleReference = joinedAngleReference(kind, picked, evalVal);
        }
      }
      const isDupIn = (list: readonly ParametricConstraint[] | undefined) =>
        (list ?? []).some((c) => {
          if (c.kind !== kind || c.entityIds.length !== entityIds.length) return false;
          if (entityIds.length === 1 && c.pointIndices && c.pointIndices.length > 0) {
            // Quick-apply creates entity-level / default-segment (seg 0) constraints.
            // Treat seg-0 pointIndices (`[0, 1]`, `[1, 0]`, `[0]`) as equivalent to default seg-0,
            // while keeping non-default segments (e.g. `[1, 2]`) and vertex-specific `fix` distinct!
            if (kind === 'fix') return false;
            const pts = c.pointIndices;
            const isSeg0 =
              (pts.length === 1 && pts[0] === 0) ||
              (pts.length >= 2 &&
                ((pts[0] === 0 && pts[1] === 1) ||
                  ((kind === 'horizontal' || kind === 'vertical' || kind === 'distance') &&
                    pts[0] === 1 &&
                    pts[1] === 0)));
            if (!isSeg0) return false;
          }
          if (kind === 'symmetric' || kind === 'angle') {
            return c.entityIds.every((id, idx) => id === entityIds[idx]);
          }
          const a = [...c.entityIds].sort().join('|');
          const b = [...entityIds].sort().join('|');
          return a === b;
        });
      if (isDupIn(doc.constraints)) {
        return fail(paramMsg('duplicateRule', { what: constraintKindName(kind, uiLang) }, uiLang));
      }
      const rawConstraint: ParametricConstraint = {
        id: createId('con'),
        category,
        kind,
        entityIds,
        ...(angleReference ? { angleReference } : {}),
        ...(category === 'dimensional' && expression
          ? { expression: expression.trim(), ...(isPlainNum ? { targetValue: num } : {}) }
          : {}),
      };
      // Minimal-change anchors: a new dimension keeps its first object in place (owner review §2.7).
      const scopeEntityIds = new Set(entityIds);
      const prepare = (d: CadDocument) => {
        const cornered = kind === 'coincident' ? closeCornerForCoincident(d, rawConstraint) : { doc: d, constraint: rawConstraint };
        const trial = {
          ...cornered.doc,
          constraints: [...(d.constraints ?? []), cornered.constraint],
          settings: { ...d.settings, showConstraints: true },
        };
        const solved = solveConstraintsSafe(trial, {
          scopeEntityIds,
          minimalChange: anchorsForConstraints([cornered.constraint], trial.entities),
        });
        return { constraint: cornered.constraint, solved };
      };
      // Validate synchronously so conflicts keep Quick-Dim input open.
      const { constraint: newConstraint, solved: preSolved } = prepare(doc);
      if (preSolved.rolledBack) {
        const explained = explainConstraintFailure(
          { ...doc, constraints: [...(doc.constraints ?? []), newConstraint] },
          [newConstraint.id],
          uiLang,
        );
        appendLogs([`CONSTRAINT: ${explained.message || preSolved.warning || ''}`]);
        const resolve = conflictResolveState(constraintKindName(kind, uiLang), doc, { constraints: [newConstraint] }, explained.removableIds);
        const cur = activeCommandRef.current;
        if (resolve && (!cur || cur.name === 'CONSTRAINT_RESOLVE')) {
          setActiveCommand(resolve);
          return false; // a real one-click fix now waits on the command line
        }
        // No single rule to remove (or another command is running): say what is wrong right at the value box.
        return explained.message || preSolved.warning || paramMsg('unstable', undefined, uiLang);
      }
      let warningMsg: string | null = null;
      const constraintUndoLabel = resolveCommandUndoLabel('CONSTRAIN_PICK', { constraintKind: kind });
      commitDocChange(
        (d) => {
          if (isDupIn(d.constraints)) {
            warningMsg = paramMsg('duplicateRule', { what: constraintKindName(kind, uiLang) }, uiLang);
            return d;
          }
          if (entityIds.some((id) => !d.entities.some((e) => e.id === id))) return d;
          const solved = d === doc ? preSolved : prepare(d).solved;
          if (solved.rolledBack) {
            warningMsg = solved.warning ?? paramMsg('unstable', undefined, uiLang);
            return d;
          }
          return solved.doc;
        },
        true,
        {
          skipConstraintSolve: true,
          undoLabel: constraintUndoLabel,
          onOutcome: (applied) => {
            if (warningMsg) appendLogs([`CONSTRAINT: ${warningMsg}`]);
            else if (applied) {
              appendLogs([
                `CONSTRAINT: ${paramMsg('pickApplied', { label: `${constraintKindName(kind, uiLang)}${expression ? ` = ${expression}` : ''}`, n: entityIds.length }, uiLang)}`,
              ]);
            }
          },
        },
      );
      // The value now works: a fix offered earlier for the old value is stale.
      setActiveCommand((cur) => (cur?.name === 'CONSTRAINT_RESOLVE' ? null : cur));
      return true;
    },
    [currentTab.beditSession, doc, commitDocChange, appendLogs, uiLang],
  );

  // A ZIP of drawings opens each drawing through this same path (see `openKind === 'zip'`).
  const loadImportedFileSelfRef = useRef<((file: File, origin?: SaveOrigin, openCopy?: boolean) => Promise<void>) | null>(null);
  // Open .dwg, .dxf, .pdf, .dwt, .f2d or dropped raster image
  const loadImportedFile = useCallback(
    async (file: File | DesktopDxf, origin = 'token' in file ? undefined : fileSaveOrigin(file), openCopy = false, pictures?: BatchPictures) => {
      if (getAppUpdateState().status === 'installing') return;
      // Imports can overlap (a second Open or a drop while a large DXF is read): each one only touches its
      // own banner (by id) and banner timer.
      const importId = ++importSeq;
      let releaseLargeDxf: (() => void) | undefined;
      let ownBannerTimer: number | undefined;
      // Keep the untouched opened file with the tab it creates (opt-in feedback attachment), or — when the
      // import throws — as the "file that failed to open" so a bug report can still include it.
      let openedSource: CapturedSourceFile | null = null;
      try {
        const lower = file.name.toLowerCase();
        const nativeDxf = 'token' in file;
        const openKind = nativeDxf ? 'supported' : classifyOpenFile(lower);
        if (openKind === 'zip' && !nativeDxf) {
          // A ZIP of drawings (the one Save All makes): each drawing in it opens in its own tab, nothing else
          // in it is opened, and a ZIP that is damaged, locked, too large or unsafe opens nothing at all.
          let contents: ReturnType<typeof readDrawingZip>;
          try {
            if (file.size > MAX_DRAWING_ZIP_BYTES) throw new DrawingZipError('too-large');
            contents = readDrawingZip(new Uint8Array(await file.arrayBuffer()));
          } catch (err) {
            const refusal = drawingZipRefusal(file.name, err, uiLang);
            if (err instanceof DrawingZipError && err.problem === 'no-drawings') {
              setRefusedFiles(prev => withOpenProblem(prev, { name: file.name, zip: true, noDrawingsNotice: refusal }));
            }
            recordUsageFriction('import_failed_other');
            setFileNotice(refusal);
            appendLogs([refusal]);
            return;
          }
          const names = contents.drawings.map(d => d.name).join(', ');
          const skippedLine = contents.skipped.length
            ? trFmt('Left out of "{file}" because they are not drawings: {files}.', { file: file.name, files: contents.skipped.join(', ') }, uiLang)
            : '';
          appendLogs([
            trFmt('"{file}" holds {count} drawings; each opens in its own tab: {files}.', { file: file.name, count: contents.drawings.length, files: names }, uiLang),
            ...(skippedLine ? [skippedLine] : []),
          ]);
          for (const d of contents.drawings) {
            const inner = new File([d.bytes as unknown as BlobPart], d.name, { lastModified: file.lastModified });
            await loadImportedFileSelfRef.current?.(inner, undefined, false);
          }
          if (skippedLine) setFileNotice(skippedLine);
          return;
        }
        if (openKind !== 'supported') {
          // Not a malfunction: say which types work instead of a parser error and an error-report offer.
          const refused = { name: file.name, zip: openKind === 'zip' };
          recordUsageFriction('import_unsupported_type');
          setRefusedFiles(prev => withOpenProblem(prev, refused));
          appendLogs([unsupportedOpenLog(refused, uiLang)]);
          return;
        }
        // The same file opened again (ny-fane-navne-dubletfil-01). Same name and the same bytes as the file an
        // open tab came from: switch to that tab instead of a numbered copy. Images are placed in the current
        // drawing and a desktop DXF read by the host cannot be fingerprinted here, so neither is compared.
        const isImage = !nativeDxf && /\.(png|jpe?g|webp|gif|bmp)$/i.test(lower);
        const isTemplateFile = !nativeDxf && (lower.endsWith('.dwt') || lower.endsWith('.f2dt'));
        const openedHash = nativeDxf || isImage || isTemplateFile ? null : await fileFingerprint(file);
        const duplicate = isImage || isTemplateFile || openCopy ? null : findOpenDuplicate(tabsRef.current, file.name, openedHash);
        if (duplicate?.kind === 'same' && !nativeDxf) {
          const open = tabsRef.current[duplicate.index];
          const unsaved = Boolean(open.dirty || open.beditSession?.dirty);
          const baseNotice = formatUi(tUi(unsaved ? 'openDuplicate.switchedUnsaved' : 'openDuplicate.switched', uiLang), { file: file.name });
          duplicateOpenRef.current = { notice: baseNotice, tabId: open.tabId, file, origin };
          setActiveTabIdx(duplicate.index);
          clearAllCommands();
          setFileNotice(baseNotice);
          appendLogs([`Already open: "${file.name}". Switched to its tab.`]);
          // Its pictures chosen with it are its own, never placed again; attach any missing picture to the live open
          // tab (including savedDoc while in Block Editor) without touching any other edits on the drawing.
          const candidateDocs = open.beditSession ? [open.doc, open.beditSession.savedDoc] : [open.doc];
          const loadedPictures = await readBatchPicturesForDocs(candidateDocs, pictures);
          let dupNotice = baseNotice;
          if (loadedPictures.length > 0) {
            const linkedSummaries: Array<{ file: string; count: number }> = [];
            for (const item of loadedPictures) {
              let count = 0;
              for (const d of candidateDocs) count += fillLinkedImages(d, item.name, item.dataUrl, item.targetLinkKey).filled;
              if (count > 0) linkedSummaries.push({ file: item.fileName, count });
            }
            setTabs((prev) =>
              prev.map((t) => {
                if (t.tabId !== open.tabId) return t;
                let nextDoc = t.doc;
                let nextSavedDoc = t.beditSession?.savedDoc;
                for (const item of loadedPictures) {
                  nextDoc = fillLinkedImages(nextDoc, item.name, item.dataUrl, item.targetLinkKey).doc;
                  if (nextSavedDoc) nextSavedDoc = fillLinkedImages(nextSavedDoc, item.name, item.dataUrl, item.targetLinkKey).doc;
                }
                if (nextDoc === t.doc && nextSavedDoc === t.beditSession?.savedDoc) return t;
                return {
                  ...t,
                  doc: nextDoc,
                  ...(t.beditSession && nextSavedDoc && nextSavedDoc !== t.beditSession.savedDoc
                    ? { beditSession: { ...t.beditSession, savedDoc: nextSavedDoc } }
                    : {}),
                };
              }),
            );
            if (linkedSummaries.length > 0) {
              const linkedNotes = linkedSummaries.map(({ file: fName, count }) =>
                formatUi(tUi(count === 1 ? 'imageLink.found.one' : 'imageLink.found.many', uiLang), { n: count, file: fName }),
              );
              const combinedNotice = `${baseNotice} ${linkedNotes.join(' ')}`;
              dupNotice = combinedNotice;
              duplicateOpenRef.current = { notice: combinedNotice, tabId: open.tabId, file, origin };
              setFileNotice(combinedNotice);
              appendLogs(linkedNotes);
            }
          }
          pictures?.notices.push(dupNotice);
          return;
        }
        // A DXF saved with a .dwg name is read as DXF from its contents (gns-importfejl-01), just as a DWG saved
        // with a .dxf name is read as DWG below.
        const dxfInDwg = !nativeDxf && lower.endsWith('.dwg') && file.size > 0 &&
          looksLikeDxf(new Uint8Array(await file.slice(0, 256).arrayBuffer()));
        const asDxf = nativeDxf || lower.endsWith('.dxf') || dxfInDwg;
        if (asDxf) {
          // Don't let two very large buffers claim the same available memory.
          if (file.size > DXF_CONFIRM_BYTES) {
            const previous = largeDxfQueue.current;
            largeDxfQueue.current = new Promise<void>(resolve => { releaseLargeDxf = resolve; });
            await previous;
          }
          if (!await checkDxf(file)) throw new DxfImportCancelledError();
          if (getAppUpdateState().status === 'installing') return;
        }
        const startedAt = performance.now();
        openedSource = await captureOpenedSourceFile(file);
        if (!nativeDxf && /\.(png|jpe?g|webp|gif|bmp)$/i.test(lower)) {
          handleAttachImageFile(file);
          return;
        }
        if (!nativeDxf && (lower.endsWith('.pdf') || lower.endsWith('.ai'))) {
          const result = await (lower.endsWith('.pdf') ? handleImportPdfFile : handleImportAiFile)(file, openedSource, origin, openedHash);
          recordVectorImport(file, openedSource, result);
          return;
        }
        if (!nativeDxf && lower.endsWith('.svg')) {
          const svgText = await file.text();
          if (getAppUpdateState().status === 'installing') return;
          // The size is shown in mm before anything is placed (svg-import-kurver-01).
          const choice = await askSvgSize(file.name, svgText, doc.settings.units);
          if (!choice) {
            appendLogs([`Opening "${file.name}" was cancelled.`]);
            return;
          }
          const res = applySvgPaint(choice.base ?? await readVectorSvg(svgText, file.name.replace(/\.svg$/i, ''), {
            targetUnits: doc.settings.units,
            dpi: choice.dpi,
            scaleFactor: choice.scaleFactor,
          }), choice.paint);
          if (res.limit) {
            setFileNotice(svgLimitMessage(res.limit, (t, v) => trFmt(t, v, uiLang)));
            return;
          }
          const canvas = canvasRef.current;
          res.doc.camera = fitCameraForDoc(res.doc, canvas?.clientWidth || 900, canvas?.clientHeight || 600);
          setTabs((prev) => {
            const next = placeImportedTab(prev, makeFreshTab(res.doc, file.name, openedSource, origin, openedHash));
            setActiveTabIdx(next.length - 1);
            return next;
          });
          setFailedOpenFile(null);
          clearAllCommands();
          recordUsageFileOpen('svg');
          writeLogs([
            `Opened "${file.name}" (${drawingCounts(res.entityCount, res.doc.layers.length)}) [Vector SVG].`,
            ...svgImportSummary(res, (t) => t, (t, v) => trFmt(t, v, 'en'), 'en-US'),
            ...res.warnings.map((w) => `SVGIMPORT warning: ${w}`),
          ], true);
          if (svgImportHasLosses(res)) {
            setFileNotice(svgImportSummary(res, (t) => trUi(t, uiLang), (t, v) => trFmt(t, v, uiLang), trUi('en-US', uiLang)).join('\n'));
          }
          return;
        }
        let opened: CadDocument;
        let extraMsg = '';
        let dwgRecoveryWarning: string | null = null;
        // What reading replaced (linetypes, hatch patterns, solid fills, meshes): one line after "Opened".
        let replacedLine: string | null = null;
        // Block clips not shown as the file has them, or not read (blok-beskaering-01): said on the file card.
        let openedReplaced: OpenReplacements | undefined;
        if (!asDxf && lower.endsWith('.dwg')) {
          appendLogs([`Decoding binary DWG "${file.name}"...`]);
          const buf = await file.arrayBuffer();
          const result = await parseDwg(buf, file.name);
          opened = result.doc;
          replacedLine = openReplacementsLine(file.name, result.replaced);
          openedReplaced = result.replaced;
          // An opened DWG is never overwritten, not even an R2000 one (director, 24/12): it may be a customer's or a
          // supplier's original, and Desk2D does not yet write everything back (such as sheet viewports). The first
          // save goes to a new file; that file is the drawing's own file from then on.
          origin ??= {};
          origin.foreignDwg = result.sourceLosses ?? {};
          await bindOpenedDrawing(origin, file.name, buf, false);
          const blockCount = Object.keys(opened.blocks).length;
          const paperCount = opened.layouts.reduce((acc, l) => acc + (l.paperEntities?.length ?? 0), 0);
          if (result.recoveredWithError) {
            dwgRecoveryWarning = `Warning: DWG "${file.name}" recovered with DWG reader warning/error ${result.recoveredWithError} — drawing may be incomplete.`;
          }
          extraMsg = ` [${result.version}${blockCount > 0 ? `, ${blockCount} blocks` : ''}${paperCount > 0 ? `, ${paperCount} paper space` : ''}${result.unknownEntityCount > 0 ? `, ${result.unknownEntityCount} skipped non-2D/proxy` : ''}${result.recoveredWithError ? `, partial recovery error ${result.recoveredWithError}` : ''}]`;
        } else if (asDxf) {
          // Cancel (Esc or the banner button) and the delayed progress banner are armed before the file is
          // read, so a large drawing can be cancelled from the moment it was chosen.
          const controller = new AbortController();
          const progress = (phase: DrawingImport['phase'], percent: number | null): DrawingImport =>
            ({ id: importId, name: file.name, startedAt, phase, percent, controller });
          let current = progress('read', 0);
          let bannerShown = file.size > MAX_CAPTURED_SOURCE_BYTES;
          const publish = () => {
            bannerShown = true;
            const snapshot = current;
            setImportProgress(cur => cur && cur.id > importId ? cur : snapshot);
          };
          const report = (phase: DrawingImport['phase'], percent: number | null) => {
            current = progress(phase, percent);
            if (bannerShown) publish();
          };
          if (bannerShown) publish();
          else ownBannerTimer = window.setTimeout(publish, IMPORT_BANNER_DELAY_MS);
          const onImportKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || (e.target instanceof Element && e.target.closest('.dxf-open-dialog'))) return;
            // With imports overlapping, Esc cancels the one whose banner is shown (or any, before a banner is up).
            const shown = importProgressRef.current;
            if (shown && shown.id !== importId) return;
            controller.abort();
          };
          window.addEventListener('keydown', onImportKey, true);
          // Cancel stays armed until the drawing is applied: a Cancel click or Esc queued behind the last
          // parse step (the button is still on screen then) must not be ignored.
          const disarmCancel = () => {
            window.removeEventListener('keydown', onImportKey, true);
          };
          let buf: ArrayBuffer;
          let dxfRes: Awaited<ReturnType<typeof parseDxfBytesAsync>> | null = null;
          try {
            buf = await readDxfFile(file, controller.signal, percent => report('read', percent));
            if (controller.signal.aborted) throw new DxfImportCancelledError();
            // A DXF saved as UTF-16 (Notepad's "Unicode") is read as UTF-8 text; the original file is not overwritten.
            const utf16 = utf16ToUtf8(new Uint8Array(buf));
            const bytes = utf16 ?? new Uint8Array(buf);
            if (!looksLikeBinaryDwg(bytes)) {
              report('parse', 0);
              dxfRes = await parseDxfBytesAsync(bytes, file.name, {
                signal: controller.signal,
                isMemoryExhausted: () => isJsHeapNearLimit(),
                relieveMemory: () => relieveJsHeap(),
                onProgress: fraction => report('parse', Math.floor(fraction * 100)),
              });
              report('index', null);
              // The read drawing still has to be laid out, rendered and indexed: stop here, with the clear
              // message, rather than in the renderer's "Out of Memory" page while it is shown.
              const sceneLeaves = estimateExpandedLeaves(dxfRes.doc, 5_000_000);
              if (!(await hasHeapRoomToApplyImport({ fileBytes: file.size, sceneLeaves }))) {
                if (controller.signal.aborted) throw new DxfImportCancelledError();
                throw new DxfImportTooLargeError(file.name);
              }
              const scene = dxfRes.doc;
              const version = openedDxfVersion(buf);
              if (origin) origin.dxfVersion = version;
              // Saving never writes DXF over a file named .dwg: the first save goes to a new file.
              await bindOpenedDrawing(origin, file.name, buf, !dxfInDwg && !utf16 && !!version && !dxfRes.skippedCount && !scene.settings.unsupportedSourceUnits);
              rememberComplexDxf(origin, buf, scene);
              if (controller.signal.aborted) throw new DxfImportCancelledError();
              const ready = scenePreparation.current.then(() => prepareImportedScene(scene, controller.signal));
              scenePreparation.current = ready.catch(() => {});
              await ready;
              if (controller.signal.aborted) throw new DxfImportCancelledError();
            }
          } catch (err) {
            disarmCancel();
            throw err;
          } finally {
            window.clearTimeout(ownBannerTimer);
          }
          if (!dxfRes) {
            disarmCancel();
            if (origin) origin.protectExisting = true;
            // A binary DWG saved as .dxf: its decoder cannot report progress or cancel, so drop the banner.
            setImportProgress((cur) => (cur && cur.id === importId ? null : cur));
            appendLogs([`Decoding binary DWG "${file.name}"...`]);
            const result = await parseDwg(buf, file.name);
            opened = result.doc;
            replacedLine = openReplacementsLine(file.name, result.replaced);
            openedReplaced = result.replaced;
            const blockCount = Object.keys(opened.blocks).length;
            const paperCount = opened.layouts.reduce((acc, l) => acc + (l.paperEntities?.length ?? 0), 0);
            if (result.recoveredWithError) {
              dwgRecoveryWarning = `Warning: DWG "${file.name}" recovered with DWG reader warning/error ${result.recoveredWithError} — drawing may be incomplete.`;
            }
            extraMsg = ` [Binary DWG ${result.version} detected inside .dxf${blockCount > 0 ? `, ${blockCount} blocks` : ''}${paperCount > 0 ? `, ${paperCount} paper space` : ''}${result.unknownEntityCount > 0 ? `, ${result.unknownEntityCount} skipped non-2D/proxy` : ''}${result.recoveredWithError ? `, partial recovery error ${result.recoveredWithError}` : ''}]`;
          } else {
            if (bannerShown) {
              // Commit "preparing" (which has no Cancel) now and let it paint before the synchronous
              // fit/first-render work of a very large drawing. Otherwise React may commit it inside that
              // long task, and the frozen screen keeps showing "100 %" with a Cancel button that no longer
              // works (a click on it would then land on the panel underneath once the banner goes away).
              flushSync(() => setImportProgress(cur =>
                cur && cur.id > importId ? cur : progress('display', null)));
              await new Promise<void>((resolve) => {
                // rAF does not fire in a hidden/minimised window: the timeout keeps the import moving.
                requestAnimationFrame(() => setTimeout(resolve, 0));
                setTimeout(resolve, 120);
              });
            }
            disarmCancel();
            if (controller.signal.aborted) throw new DxfImportCancelledError();
            opened = dxfRes.doc;
            replacedLine = openReplacementsLine(file.name, dxfRes.replaced);
            openedReplaced = dxfRes.replaced;
            const blockCount = Object.keys(opened.blocks).length;
            const paperCount = opened.layouts.reduce((acc, l) => acc + (l.paperEntities?.length ?? 0), 0);
            const parts: string[] = dxfInDwg ? ['DXF detected inside .dwg'] : [];
            if (blockCount > 0) parts.push(`${blockCount} blocks`);
            if (paperCount > 0) parts.push(`${paperCount} paper space`);
            if (dxfRes.skippedCount > 0) {
              parts.push(`${dxfRes.skippedCount} skipped unsupported (${dxfRes.skippedTypes.slice(0, 4).join(', ')})`);
            }
            if (parts.length > 0) extraMsg = ` [${parts.join(', ')}]`;
          }
        } else if (lower.endsWith('.dwt') || lower.endsWith('.f2dt')) {
          const buf = await file.arrayBuffer();
          const bytes = new Uint8Array(buf);
          if (lower.endsWith('.dwt') && looksLikeBinaryDwg(bytes)) {
            appendLogs([`Decoding binary DWT "${file.name}"...`]);
            const result = await parseDwg(buf, file.name);
            // A template opens as a NEW drawing based on it (layers, styles & blocks, no geometry kept from the template file).
            opened = instantiateTemplateDocument(result.doc, file.name.replace(/\.dwt$/i, ''));
            const blockCount = Object.keys(opened.blocks).length;
            const paperCount = opened.layouts.reduce((acc, l) => acc + (l.paperEntities?.length ?? 0), 0);
            if (result.recoveredWithError) {
              dwgRecoveryWarning = `Warning: DWG "${file.name}" recovered with DWG reader warning/error ${result.recoveredWithError} — drawing may be incomplete.`;
            }
            extraMsg = ` [Binary DWT ${result.version}${blockCount > 0 ? `, ${blockCount} blocks` : ''}${paperCount > 0 ? `, ${paperCount} paper space` : ''}${result.unknownEntityCount > 0 ? `, ${result.unknownEntityCount} skipped non-2D/proxy` : ''}${result.recoveredWithError ? `, partial recovery error ${result.recoveredWithError}` : ''}]`;
          } else {
            const text = decodeDrawingText(bytes);
            opened = deserializeTemplate(text, file.name.replace(/\.(dwt|f2dt)$/i, ''));
            extraMsg = lower.endsWith('.f2dt') ? ' [Desk2D template .f2dt]' : ' [Template .dwt]';
          }
        } else {
          const buf = await file.arrayBuffer();
          await bindOpenedDrawing(origin, file.name, buf, lower.endsWith('.f2d'));
          opened = deserializeProject(decodeDrawingText(buf), file.name.replace(/\.f2d$/i, ''));
          // Older files can cache a plausible number for a formula that mixes scales.
          opened = syncDocumentTables(opened, true);
        }
        // A file's IMAGE shows its picture when the picture file came with the drawing (billede-i-dxf-01).
        const productionNote = productionDataDropped(opened) ? tUi('productionExchange.open', uiLang) : '';
        opened = await fillFromBatchPictures(opened, pictures);
        if (opened.settings.unsupportedSourceUnits) {
          appendLogs([`Warning: "${file.name}" — ${opened.settings.unsupportedSourceUnits.replace(' Nothing was changed.', '')} Laser Cleanup asks you to resolve the unit declaration.`]);
        }
        const canvas = canvasRef.current;
        opened.camera = fitCameraForDoc(opened, canvas?.clientWidth || 900, canvas?.clientHeight || 600);
        if (opened.activeSpace === 'model' && (!opened.tiledVports || opened.tiledVports === 'single')) {
          opened.camera = fitDockedCamera(opened.camera, canvas);
        }
        if (getAppUpdateState().status === 'installing') return;
        // Keep the parsed drawing as the saved copy. Flattening is a visible, undoable edit.
        const flattenOnOpen = (asDxf || lower.endsWith('.dwg')) && readPure2DImports();
        const flat = flattenOnOpen && countDocumentZ(opened).zValues ? flattenDocument2D(opened) : opened;
        const flatNote = flat !== opened ? tUi('pure2d.opened', uiLang) : '';
        const createdTabId = createId('tab');
        setTabs((prev) => {
          let nextTab: DocTabState;
          if (isTemplateFile) {
            // A .dwt / .f2dt template opens as a brand-new untitled drawing with no link to the template file on disk.
            const untitledName = untitledTabName(prev, uiLang);
            const namedDoc: CadDocument = { ...opened, name: untitledName };
            const fileName = formatDrawingFileName(untitledName, defaultDrawingFormat);
            nextTab = { ...makeNewDrawingTab(namedDoc, fileName, createdTabId), fromTemplate: file.name };
          } else {
            nextTab = makeFreshTab(opened, file.name, openedSource, origin, openedHash, createdTabId);
            if (flat !== opened) {
              const snapshot = historySnapshot(opened);
              nameUndoStep(snapshot, 'PURE2D');
              nextTab = {
                ...withSavedCopies([nextTab])[0], doc: flat, dirty: true, editRevision: 1,
                undoStack: [snapshot],
              };
            }
          }
          const next = placeImportedTab(prev, nextTab);
          setActiveTabIdx(next.length - 1);
          return next;
        });
        setFailedOpenFile(null);
        clearAllCommands();
        if (isTemplateFile) {
          const tplNotice = formatTemplateSetupNotice(file.name, opened, uiLang);
          publishOutcome({ cmd: 'NEW', summary: tplNotice, tone: 'info', tabId: createdTabId }, opened);
        }
        recordUsageFileOpen(lower);
        if (!nativeDxf) rememberOpenedRef.current(file as File, origin, openedHash, createdTabId);
        // Wire connections the other program broke are released, never redrawn (ledning-dwg-forbindelse-01).
        const releasedWires = releasedWireConnections(opened);
        const releasedNote = releasedWires
          ? formatUi(tUi(releasedWires === 1 ? 'wireExchange.released.one' : 'wireExchange.released.many', uiLang), { n: releasedWires, file: file.name })
          : '';
        // A file's IMAGE whose picture file was not opened with it is a placeholder (billede-i-dxf-01): say which, and how.
        const missingPictures = missingImageFiles(opened);
        const picturesNote = missingPictures.length
          ? formatUi(tUi(missingPictures.length === 1 ? 'imageLink.open.one' : 'imageLink.open.many', uiLang), { n: missingPictures.length, names: missingPictures.join(', ') })
          : '';
        const clipNote = blockClipOpenNote(openedReplaced?.blockClips, file.name, uiLang) ?? '';
        // A sheet the file gives no paper for keeps a guessed size, and the user is told (toast-over-gembanner-01, S4).
        const guessedSheets = guessedSheetPapers(opened);
        const paperOf = (name: string) => opened.layouts.find((l) => l.name === name)?.paperSize ?? '';
        const guessedNote = guessedSheets.length === 0 ? ''
          : guessedSheets.length === 1
            ? formatUi(tUi('sheetPaper.guessed.one', uiLang), { file: file.name, sheet: guessedSheets[0], paper: paperOf(guessedSheets[0]) })
            : formatUi(tUi('sheetPaper.guessed.many', uiLang), {
              file: file.name, n: guessedSheets.length, list: guessedSheets.map((n) => `${n} (${paperOf(n)})`).join(', '),
            });
        const openNotice = [flatNote, productionNote, releasedNote, picturesNote, clipNote, guessedNote].filter(Boolean).join(' ');
        writeLogs([
          ...(dwgRecoveryWarning ? [dwgRecoveryWarning] : []),
          `Opened "${file.name}" (${drawingCounts(opened.entities.length, opened.layers.length)})${extraMsg}.`,
          ...(replacedLine ? [replacedLine] : []),
          ...(productionNote ? [productionNote] : []),
          ...(releasedNote ? [releasedNote] : []),
          ...(picturesNote ? [picturesNote] : []),
          ...(clipNote ? [clipNote] : []),
          ...(guessedNote ? [guessedNote] : []),
          ...(flatNote ? [flatNote] : []),
        ], true);
        if (openNotice) {
          setFileNotice(openNotice);
          pictures?.notices.push(openNotice);
        }
      } catch (err) {
        if (err instanceof DxfImportCancelledError) {
          appendLogs([trFmt("Opening \"{v0}\" cancelled — nothing was changed.", { v0: file.name }, uiLang)]);
          return;
        }
        if (err instanceof DxfImportTooLargeError) {
          const tooLarge = dxfTooLargeText(file.name, err.message, uiLang);
          recordUsageFriction('import_failed_dxf');
          setFileNotice(tooLarge);
          // The message already names the file and is localized, so it is logged as-is (no English prefix).
          appendLogs([tooLarge]);
          return;
        }
        const msg = (err as Error).message || String(err);
        const failLower = file.name.toLowerCase();
        const failKey = failLower.endsWith('.dwg')
          ? 'import_failed_dwg'
          : failLower.endsWith('.dxf')
            ? 'import_failed_dxf'
            : failLower.endsWith('.svg')
              ? 'import_failed_svg'
              : failLower.endsWith('.pdf')
                ? 'import_failed_pdf'
                : 'import_failed_other';
        recordUsageFriction(failKey);
        // Every file that does not open gets a line on the file card with its name and the reason, and the card
        // offers the error report (gns-importfejl-01, finde-fejl K1). Several files share the one card.
        const head = 'token' in file || file.size === 0 ? null : new Uint8Array(await file.slice(0, 256).arrayBuffer().catch(() => new ArrayBuffer(0)));
        const failure = drawingFailure(file.name, err, file.size, !!head && looksLikeDxf(head));
        setDrawingFailures(prev => withOpenProblem(prev, failure));
        drawingFailureSources.current.set(file.name, openedSource);
        setFailedOpenFile(openedSource);
        // A known category says enough. Only an unexpected error keeps its message for the error report.
        const known = failure.reason !== 'read';
        recordDiagnosticError('import', known ? technicalDetail(failure, 'en') : `Error opening "${file.name}": ${msg}`, undefined, { handled: true });
        appendLogs([trFmt('Could not open "{v0}" — {v1}', { v0: file.name, v1: technicalDetail(failure, uiLang) }, uiLang) +
          (known ? '' : ` (${msg})`)]);
      } finally {
        releaseLargeDxf?.();
        window.clearTimeout(ownBannerTimer);
        // Keep "preparing" visible until the opened drawing has painted its first frame.
        requestAnimationFrame(() =>
          requestAnimationFrame(() => setImportProgress((cur) => (cur && cur.id === importId ? null : cur))),
        );
      }
    },
    [appendLogs, writeLogs, checkDxf, askSvgSize, clearAllCommands, defaultDrawingFormat, handleAttachImageFile, handleImportPdfFile, handleImportAiFile, recordVectorImport, placeImportedTab, setTabs, uiLang],
  );

  // billednavn-dxf-01 & billede-til-kollega D2: File > Open, a drop and the desktop app open drawings and picture files
  // chosen together alike. Drawings first, in any order chosen: each shows the pictures it links to (by name, without
  // case) in its own tab. When opened alongside a drawing, an unmatched picture is NEVER placed on another open tab —
  // instead a clear notice explains that it matched no image frame in the opened drawing. Standalone pictures still open
  // on the active drawing as before.
  const openFilesTogether = useCallback(
    async <T,>(items: readonly T[], nameOf: (item: T) => string, pictureOf: (item: T) => File | null,
      open: (item: T, pictures: BatchPictures) => Promise<void>, same?: (a: T, b: T) => boolean) => {
      const plan = planOpenTogether(items, nameOf, same);
      const files = new Map<string, File>();
      for (const [key, item] of plan.pictures) {
        const picture = pictureOf(item);
        if (picture) files.set(key, picture);
      }
      const filesByPath = new Map<string, File>();
      for (const [pathKey, item] of plan.picturesByPath) {
        const picture = pictureOf(item);
        if (picture) filesByPath.set(pathKey, picture);
      }
      const batch: BatchPictures = { files, filesByPath, ambiguous: plan.ambiguous, conflicted: new Set(), used: new Set(), notices: [] };
      for (const item of plan.ordered) {
        const name = nameOf(item);
        if (isPictureFileName(name)) {
          if (plan.hasDrawings || batch.used.has(pictureFileKey(name))) continue;
        }
        await open(item, batch);
      }
      const extraNotes: string[] = [];
      // Two different files of one name, or one bare file matching multiple distinct paths in a drawing: never guessed.
      const unclear = [...batch.conflicted];
      if (unclear.length) {
        const names = unclear.map((key) => nameOf(items.find((item) => pictureFileKey(nameOf(item)) === key)!).split(/[\\/]/).pop());
        extraNotes.push(formatUi(tUi('imageLink.openTwice', uiLang), { names: names.join(', ') }));
      }
      // Pictures chosen alongside a drawing that matched no image frame in the opened drawing(s): never touch other tabs.
      const unmatched = unmatchedBatchPictures(plan, batch.used, nameOf);
      if (unmatched.length) {
        extraNotes.push(
          formatUi(tUi(unmatched.length === 1 ? 'imageLink.unmatched.one' : 'imageLink.unmatched.many', uiLang), {
            n: unmatched.length,
            names: unmatched.join(', '),
          }),
        );
      }
      if (extraNotes.length) {
        setFileNotice([...batch.notices, ...extraNotes].join(' '));
        appendLogs(extraNotes);
      }
    },
    [appendLogs, uiLang],
  );
  const sameDroppedFile = (a: File, b: File) => a.size === b.size && a.lastModified === b.lastModified;

  // Desktop / RDS file-association boot & macOS Finder open-while-running hook:
  // 1) Native Tauri 2 desktop app (`take_pending_open_files` IPC command + `desk2d:pending-open-files` event)
  // 2) Zero-dependency Windows RDS Edge `--app` launcher (`?openToken=...` one-time loopback endpoint)
  const desktopOpenFileRef = useRef(loadImportedFile);
  desktopOpenFileRef.current = loadImportedFile;
  loadImportedFileSelfRef.current = loadImportedFile;
  const openFilesTogetherRef = useRef(openFilesTogether);
  openFilesTogetherRef.current = openFilesTogether;
  const desktopBootOpenRanRef = useRef(false);
  useEffect(() => {
    const tauriInvoke = getTauriInvoke();
    if (tauriInvoke) {
      let draining = false;
      let rescanNeeded = false;
      const drainPendingOpenFiles = () => {
        if (draining) {
          rescanNeeded = true;
          return;
        }
        draining = true;
        void (async () => {
          try {
            do {
              rescanNeeded = false;
              const items = await tauriInvoke('take_pending_open_files');
              if (Array.isArray(items)) {
                if (items.length > 0) startNewOpenRef.current();
                // billednavn-dxf-01: drawings and picture files opened together (several files on the app's icon)
                // are opened as by File > Open: a picture a drawing links to is shown in it, not placed again.
                const bytesFiles = new Map<object, File>();
                const bytesFile = (item: { name: string; bytes: number[] }) => {
                  let f = bytesFiles.get(item);
                  if (!f) bytesFiles.set(item, f = new File([new Uint8Array(item.bytes)], item.name, { type: pictureMimeType(item.name) }));
                  return f;
                };
                await openFilesTogetherRef.current(items.filter((item) => item && typeof item.name === 'string'), (item) => item.name,
                  (item) => (Array.isArray(item.bytes) ? bytesFile(item) : null), async (item, pictures) => {
                  if (item.error === 'too-large' && typeof item.size === 'number') {
                    await checkDxf({ name: item.name, size: item.size });
                  } else if (item.error) {
                    const message = trBi("Cannot read file. Try File → Open.", "Filen kunne ikke læses. Prøv Filer → Åbn.", uiLang);
                    setFileNotice(message);
                    appendLogs([message]);
                  } else if (typeof item.token === 'number' && typeof item.size === 'number') {
                    const f: DesktopDxf = {name: item.name, size: item.size, token: item.token, invoke: tauriInvoke};
                    try {
                      markDirectFile();
                      await desktopOpenFileRef.current(f, item.origin_id ? { id: item.origin_id } : undefined, false, pictures);
                    } finally {
                      await tauriInvoke('close_pending_dxf', {token: f.token}).catch(() => {});
                    }
                  } else if (Array.isArray(item.bytes)) {
                    markDirectFile();
                    await desktopOpenFileRef.current(bytesFile(item), item.origin_id ? { id: item.origin_id } : undefined, false, pictures);
                  }
                });
              }
            } while (rescanNeeded);
          } catch {
            // Ignore outside desktop shell
          } finally {
            draining = false;
          }
        })();
      };
      if (!desktopBootOpenRanRef.current) {
        desktopBootOpenRanRef.current = true;
        drainPendingOpenFiles();
      }
      window.addEventListener('desk2d:pending-open-files', drainPendingOpenFiles);
      return () => {
        window.removeEventListener('desk2d:pending-open-files', drainPendingOpenFiles);
      };
    }
    if (desktopBootOpenRanRef.current) return;
    desktopBootOpenRanRef.current = true;
    try {
      const params = new URLSearchParams(window.location.search);
      const token = params.get('openToken');
      if (token && (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost')) {
        params.delete('openToken');
        const nextUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}${window.location.hash}`;
        window.history.replaceState(null, '', nextUrl);
        void fetch(`/__open_file?token=${encodeURIComponent(token)}`, { cache: 'no-store' })
          .then(async (res) => {
            if (!res.ok) return;
            const rawName = res.headers.get('X-Free2dCad-Filename') || 'drawing.f2d';
            const decodedName = decodeURIComponent(rawName);
            const buf = await res.arrayBuffer();
            const direct = new File([buf], decodedName);
            markDirectFile();
            startNewOpenRef.current();
            await loadImportedFile(direct);
          })
          .catch(() => {
            // Ignore when no launcher file endpoint is present
          });
      }
    } catch {
      // Ignore URL parsing errors
    }
  }, [loadImportedFile]);

  // Multi-tab per-window autosave:
  // 1) Saves ALL dirty tabs in this window (single doc as compact `.f2d`, multiple dirty tabs as a
  //    `Free2dCadAutosaveMultiTab` bundle) so multi-tab windows never lose any dirty drawing on crash!
  // 2) Debounced 1.5s ONLY when any dirty tab has un-flushed edits (`editRevision > savedRevision`) — NEVER on pan/zoom!
  // 3) Flushes ALL dirty tabs on tab switch / pagehide.
  const tabSnapshotsRef = useRef<
    Map<
      string,
      {
        dirty: boolean;
        editRevision: number;
        doc: CadDocument;
        sourceFileName?: string;
        beditDraft: {
          savedDoc: CadDocument;
          blockName: string;
          basePoint: Point2D;
          editedEntities: CadDocument['entities'];
          editedLayers: CadDocument['layers'];
          editedBlocks: CadDocument['blocks'];
          fields: BeditTabSession['fields'];
        } | null;
      }
    >
  >(new Map());
  const savedRevisionsRef = useRef<Map<string, number>>(new Map());
  {
    const liveTabIds = new Set(tabs.map((t) => t.tabId));
    for (const k of Array.from(tabSnapshotsRef.current.keys())) {
      if (!liveTabIds.has(k)) tabSnapshotsRef.current.delete(k);
    }
    for (const t of tabs) {
      const tDoc = t.tabId === currentTab.tabId ? exportableDoc : t.beditSession ? t.beditSession.savedDoc : t.doc;
      tabSnapshotsRef.current.set(t.tabId, {
        dirty: Boolean(t.dirty || t.beditSession?.dirty),
        editRevision: t.editRevision,
        doc: tDoc,
        sourceFileName: t.sourceFileName,
        beditDraft: t.beditSession?.dirty
          ? {
              savedDoc: t.beditSession.savedDoc,
              blockName: t.beditSession.blockName,
              basePoint: t.beditSession.basePoint,
              editedEntities: t.doc.entities,
              editedLayers: t.doc.layers,
              editedBlocks: t.doc.blocks,
              fields: t.beditSession.fields,
            }
          : null,
      });
    }
  }

  /** Dirty tab documents to autosave (pending block-editor drafts merged in), plus `extraDocs`. */
  const collectDirtyAutosaveDocs = useCallback(
    (extraDocs?: CadDocument[]): CadDocument[] => {
      const dirtyDocs: CadDocument[] = [];
      for (const snap of tabSnapshotsRef.current.values()) {
        if (!snap.dirty) continue;
        if (snap.beditDraft) {
          try {
            const mergedBeditDoc = saveBlockEditorSession(
              snap.beditDraft.savedDoc,
              snap.beditDraft.blockName,
              snap.beditDraft.editedEntities,
              snap.beditDraft.basePoint,
              snap.beditDraft.editedLayers,
              snap.beditDraft.editedBlocks,
              snap.beditDraft.fields,
            );
            dirtyDocs.push(rememberAutosaveFileName(refreshGroupedPartsLists(mergedBeditDoc), snap.sourceFileName));
            continue;
          } catch {
            // Fall back to base savedDoc if block cycle prevents merge
          }
        }
        dirtyDocs.push(rememberAutosaveFileName(snap.doc, snap.sourceFileName));
      }
      if (extraDocs) {
        for (const d of extraDocs) dirtyDocs.push(d);
      }
      return dirtyDocs;
    },
    [],
  );

  const buildWindowAutosavePayload = useCallback(
    (extraDocs?: CadDocument[]): { docName: AutosaveLabel; serialized: string } | null => {
      const dirtyDocs = collectDirtyAutosaveDocs(extraDocs);
      if (dirtyDocs.length === 0) return null;
      if (dirtyDocs.length === 1) {
        return { docName: autosaveLabel(dirtyDocs), serialized: serializeAutosaveProject(dirtyDocs[0]) };
      }
      const bundle = {
        format: 'Free2dCadAutosaveMultiTab',
        schemaVersion: 1,
        docs: dirtyDocs.map((d) => serializeAutosaveProject(d)),
      };
      return {
        docName: autosaveLabel(dirtyDocs),
        serialized: JSON.stringify(bundle),
      };
    },
    [collectDirtyAutosaveDocs],
  );

  const idbAutosaveTimerRef = useRef<number | null>(null);
  /** One heavy (IndexedDB) autosave serializes at a time; edits meanwhile queue exactly one follow-up run. */
  const heavyAutosaveBusyRef = useRef(false);
  const heavyAutosavePendingRef = useRef(false);

  /** Record revisions actually written and drop any tab that is now clean or closed. */
  const syncSavedRevisions = useCallback((writtenRevs: ReadonlyMap<string, number>) => {
    ownAutosaveWrittenRef.current = true;
    for (const id of Array.from(savedRevisionsRef.current.keys())) {
      if (!writtenRevs.has(id)) {
        const snap = tabSnapshotsRef.current.get(id);
        if (!snap || !snap.dirty) savedRevisionsRef.current.delete(id);
      }
    }
    recordAutosavedRevisions(savedRevisionsRef.current, writtenRevs);
  }, []);

  /**
   * Clear this window's own recovery copy (localStorage + durable IndexedDB + synchronous clean-clear marker)
   * once no tab has unsaved changes (e.g. Undo/Redo back to saved file, Save, or Discard & Close).
   * Never touches detached `rec_...` recovery copies or an un-detached boot crash copy.
   */
  const clearOwnRecoveryCopy = useCallback((alsoUnmarkLive = false): Promise<void> => {
    if (idbAutosaveTimerRef.current !== null) {
      window.clearTimeout(idbAutosaveTimerRef.current);
      idbAutosaveTimerRef.current = null;
    }
    heavyAutosavePendingRef.current = false;
    savedRevisionsRef.current.clear();
    if (!ownBootDetachDoneRef.current && !ownAutosaveWrittenRef.current) {
      if (alsoUnmarkLive) unmarkLiveInstance(instanceIdRef.current);
      return Promise.resolve();
    }
    ownAutosaveWrittenRef.current = false;
    if (alsoUnmarkLive) unmarkLiveInstance(instanceIdRef.current);
    // A durable deletion tombstone, so an unflushed localStorage copy never comes back after a crash.
    const deleted = deleteRecoveryCopy(instanceIdRef.current);
    markInstanceAutosaveCleared(instanceIdRef.current);
    return deleted;
  }, []);
  clearOwnRecoveryCopyRef.current = clearOwnRecoveryCopy;

  const writeAutosaveIfNewer = useCallback(
    (tabId?: string, immediate = false): boolean => {
      let hasStaleSavedTab = false;
      for (const savedId of savedRevisionsRef.current.keys()) {
        const snap = tabSnapshotsRef.current.get(savedId);
        if (!snap || !snap.dirty) {
          hasStaleSavedTab = true;
          break;
        }
      }
      let hasAnyDirty = false;
      for (const snap of tabSnapshotsRef.current.values()) {
        if (snap.dirty) {
          hasAnyDirty = true;
          break;
        }
      }
      if (!hasAnyDirty) {
        if (hasStaleSavedTab || ownAutosaveWrittenRef.current) {
          void clearOwnRecoveryCopy();
          return true;
        }
        return false;
      }

      let needsFlush = hasStaleSavedTab;
      let hasHeavy = false;
      if (!needsFlush) {
        if (tabId) {
          const snap = tabSnapshotsRef.current.get(tabId);
          if (snap && snap.dirty && snap.editRevision > (savedRevisionsRef.current.get(tabId) ?? 0)) {
            needsFlush = true;
          }
        } else {
          for (const [id, snap] of tabSnapshotsRef.current.entries()) {
            if (snap.dirty && snap.editRevision > (savedRevisionsRef.current.get(id) ?? 0)) {
              needsFlush = true;
              break;
            }
          }
        }
      }
      if (!needsFlush) return false;

      for (const snap of tabSnapshotsRef.current.values()) {
        if (snap.dirty && isHeavyAutosaveDoc(snap.doc)) {
          hasHeavy = true;
          break;
        }
      }

      // Heavy drawings (e.g. 27k+ entities / 80 MB JSON) bypass synchronous localStorage JSON.stringify
      // (which exceeds 5 MB quota and stalls the UI ~180 ms) and persist asynchronously into IndexedDB!
      if (hasHeavy) {
        if (idbAutosaveTimerRef.current !== null) {
          window.clearTimeout(idbAutosaveTimerRef.current);
        }
        // Heavy drawings (100 MB+ of JSON) serialize in bounded parts straight into a Blob: never one
        // giant string, and (except on pagehide) in time slices so the UI keeps responding.
        const runAsyncIdbSave = () => {
          idbAutosaveTimerRef.current = null;
          if (heavyAutosaveBusyRef.current && !immediate) {
            heavyAutosavePendingRef.current = true;
            return;
          }
          const snapshotRevs = new Map<string, number>();
          for (const [id, snap] of tabSnapshotsRef.current.entries()) {
            if (snap.dirty) snapshotRevs.set(id, snap.editRevision);
          }
          const docs = collectDirtyAutosaveDocs();
          if (docs.length === 0) return;
          if (typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M13_AUTOSAVE_CORRUPT')) return;
          const docName = autosaveLabel(docs);
          heavyAutosaveBusyRef.current = true;
          // A time-sliced run can be overtaken (a newer autosave, an immediate flush, a save or close that
          // releases the copy). Then it must neither write its older snapshot nor clear the newer copy.
          const instanceId = instanceIdRef.current;
          void runLargeAutosaveIdbWrite(instanceId, docName, (isStale) =>
            immediate
              ? Promise.resolve(collectChunksToBlobNow(serializeAutosaveChunks(docs, autosaveFileNameOf), { maxChars: MAX_REOPENABLE_TEXT_CHARS }))
              : prepareAutosaveBlob(docs)(isStale),
          )
            .catch(() => 'failed' as const)
            .then((outcome) => {
              heavyAutosaveBusyRef.current = false;
              if (heavyAutosavePendingRef.current) {
                heavyAutosavePendingRef.current = false;
                window.setTimeout(runAsyncIdbSave, 0);
              } else if (outcome === 'too-large' && !tooLargeWarnedRef.current) {
                tooLargeWarnedRef.current = true;
                appendLogs([
                  docs.length > 1
                    ? 'Autosave warning: the open drawings together are too large for a recovery copy on this device (it could not be restored), so the recovery copy was not updated and any earlier one is older — please save manually (SAVE / Ctrl+S, e.g. as DXF).'
                    : 'Autosave warning: this drawing is too large for a recovery copy on this device (it could not be restored), so the recovery copy was not updated and any earlier one is older — please save manually (SAVE / Ctrl+S, e.g. as DXF).',
                ]);
              } else if (outcome === 'abandoned') {
                // What overtook this run may hold older content (e.g. the copy rewritten after saving another
                // tab): check again once that write has settled, so the latest edits still reach the recovery
                // copy without serializing the same drawings twice.
                const settle = scheduledAutosaveRef.current ?? Promise.resolve();
                void settle.then(() => window.setTimeout(() => writeAutosaveIfNewer(), 0));
              }
              if (outcome === 'written') {
                // Only clear any previous localStorage slot AFTER IndexedDB confirms the newer copy
                releaseInstanceAutosave(instanceId);
                syncSavedRevisions(snapshotRevs);
                quotaWarnedRef.current = false;
                tooLargeWarnedRef.current = false;
                if (TEST_HOOKS_ENABLED) {
                  const targetTabId = tabId ?? Array.from(snapshotRevs.keys())[0] ?? '';
                  const activeRev = snapshotRevs.get(targetTabId) ?? 0;
                  recordTestAutosaveCommit('idb', instanceIdRef.current, targetTabId, activeRev);
                }
              }
            });
        };
        if (immediate) {
          // On pagehide, start the IndexedDB write immediately (requestIdleCallback never fires during tab close)
          runAsyncIdbSave();
        } else {
          const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
            .requestIdleCallback;
          if (typeof ric === 'function') {
            ric(runAsyncIdbSave, { timeout: 2000 });
          } else {
            idbAutosaveTimerRef.current = window.setTimeout(runAsyncIdbSave, 0);
          }
        }
        return true;
      }

      const built = buildWindowAutosavePayload();
      if (!built) return false;
      try {
        const payloadToStore =
          typeof __FREE2DCAD_MUTANT_HARNESS__ !== 'undefined' && __FREE2DCAD_MUTANT_HARNESS__ && isMutantActive('M13_AUTOSAVE_CORRUPT')
            ? '{"corrupt_autosave_truncated":true'
            : built.serialized;
        const revs = new Map<string, number>();
        for (const [id, snap] of tabSnapshotsRef.current.entries()) {
          if (snap.dirty) revs.set(id, snap.editRevision);
        }
        const written = writeRecoveryCopy(instanceIdRef.current, built.docName, payloadToStore);
        if (written.local) {
          syncSavedRevisions(revs);
          quotaWarnedRef.current = false;
          setRecoveryNotice((n) => (n === NO_DURABLE_COPY_NOTICE ? n : null));
          if (TEST_HOOKS_ENABLED) {
            const targetTabId =
              tabId ??
              Array.from(tabSnapshotsRef.current.entries()).find(([, s]) => s.dirty)?.[0] ??
              '';
            const activeSnap = tabSnapshotsRef.current.get(targetTabId);
            recordTestAutosaveCommit(
              'localStorage',
              instanceIdRef.current,
              targetTabId,
              activeSnap?.editRevision ?? 0,
            );
          }
          void written.durable.then((ok) => {
            // localStorage reaches the disk only up to a minute later: say once that a crash can cost that minute.
            if (!ok && !durableWarnedRef.current) {
              durableWarnedRef.current = true;
              setRecoveryNotice(NO_DURABLE_COPY_NOTICE);
            }
          });
          return true;
        }
        // localStorage is full: the durable copy alone still keeps the work safe.
        void written.durable.then((ok) => {
          if (ok) {
            syncSavedRevisions(revs);
            quotaWarnedRef.current = false;
            setRecoveryNotice((n) => (n === NO_DURABLE_COPY_NOTICE ? n : null));
          } else if (!quotaWarnedRef.current) {
            quotaWarnedRef.current = true;
            appendLogs([
              'Autosave warning: Browser storage quota exceeded — existing recovery copies were preserved; please save manually (SAVE / Ctrl+S).',
            ]);
            setRecoveryNotice('Storage is full, so your latest changes have no recovery copy. Save the drawing (Ctrl+S).');
          }
        });
      } catch {
        if (!quotaWarnedRef.current) {
          quotaWarnedRef.current = true;
          appendLogs([
            'Autosave warning: Browser storage unavailable — please save your drawing manually (SAVE / Ctrl+S).',
          ]);
        }
      }
      return false;
    },
    [appendLogs, buildWindowAutosavePayload, clearOwnRecoveryCopy, syncSavedRevisions],
  );
  writeAutosaveIfNewerRef.current = writeAutosaveIfNewer;

  // Flush any pending autosave (including awaiting IndexedDB for heavy drawings) right before an update install/restart.
  flushAutosaveBeforeUpdateRef.current = async () => {
    try {
      if (!anyDirtyRef.current) {
        await clearOwnRecoveryCopy();
        return;
      }
      let hasHeavyDirty = false;
      for (const snap of tabSnapshotsRef.current.values()) {
        if (snap.dirty && isHeavyAutosaveDoc(snap.doc)) {
          hasHeavyDirty = true;
          break;
        }
      }
      if (hasHeavyDirty) {
        const built = buildWindowAutosavePayload();
        if (built) {
          const instanceId = instanceIdRef.current;
          const writtenRevs = new Map<string, number>();
          for (const [id, snap] of tabSnapshotsRef.current.entries()) {
            if (snap.dirty) writtenRevs.set(id, snap.editRevision);
          }
          if ((await runLargeAutosaveIdbWrite(instanceId, built.docName, async () => built.serialized)) === 'written') {
            releaseInstanceAutosave(instanceId);
            syncSavedRevisions(writtenRevs);
          }
        }
        return;
      }
      writeAutosaveIfNewer(undefined, true);
    } catch {
      // Never block an explicitly confirmed update install on a best-effort autosave flush.
    }
  };

  // Live window Web Lock + heartbeat + BroadcastChannel duplicate-ID guard + live recovery discovery + clean pagehide release
  const anyDirtyRef = useRef<boolean>(false);
  anyDirtyRef.current = tabs.some((t) => t.dirty || Boolean(t.beditSession?.dirty));
  const refreshRecoveryQueue = useCallback(async () => {
    const held = await queryWebLockLiveIds();
    if (held) {
      reconcileLiveInstancesWithLocks(held, instanceIdRef.current);
    }
    // One line per slot: the newest whole of its localStorage and durable IndexedDB copies (gendan-varig-kopi-01).
    const fresh = (await listRecoveryCopies(instanceIdRef.current)).filter((item) => !dismissedRecoveryIdsRef.current.has(item.id));
    setBootRecoveryQueue((prev) => {
      if (
        prev.length === fresh.length &&
        // A copy that lost one drawing keeps its id and time: compare what it holds (gendan-besked-01 R1).
        prev.every((p, i) => recoverySlotVersion(p) === recoverySlotVersion(fresh[i]))
      ) {
        return prev;
      }
      return fresh;
    });
  }, []);

  useEffect(() => {
    const bootSeq = (typeof performance !== 'undefined' ? performance.timeOrigin : Date.now()) + Math.random();
    let releaseWebLock = acquireInstanceWebLock(instanceIdRef.current);
    heartbeatInstance(instanceIdRef.current);
    void detachOwnLargeAutosaveIdb(instanceIdRef.current, undefined, initialInstanceState.detachedId).finally(() => {
      ownBootDetachDoneRef.current = true;
      void refreshRecoveryQueue();
    });
    const postGraceTimer = window.setTimeout(() => {
      void refreshRecoveryQueue();
    }, 2500);

    const hbTimer = window.setInterval(() => {
      heartbeatInstance(instanceIdRef.current);
      void refreshRecoveryQueue();
    }, 10_000);

    const onVisChange = () => {
      heartbeatInstance(instanceIdRef.current);
      if (document.visibilityState === 'hidden') {
        if (anyDirtyRef.current && !discardedOnWindowCloseRef.current) {
          writeAutosaveIfNewer(undefined, true);
        }
      } else if (document.visibilityState === 'visible') {
        void refreshRecoveryQueue();
      }
    };
    const onBlurFlush = () => {
      if (anyDirtyRef.current && !discardedOnWindowCloseRef.current) {
        writeAutosaveIfNewer(undefined, true);
      }
    };
    const onNativeFlushAutosave = () => {
      if (anyDirtyRef.current && !discardedOnWindowCloseRef.current) {
        writeAutosaveIfNewer(undefined, true);
      }
    };
    const onStorage = (ev: StorageEvent) => {
      // Ignore pure sibling heartbeat ticks so they don't re-read multi-MB payloads on every tick!
      if (ev.key === LIVE_INSTANCES_KEY) return;
      if (
        ev.key !== null &&
        ev.key !== AUTOSAVE_INDEX_KEY &&
        ev.key !== LEGACY_AUTOSAVE_KEY &&
        !ev.key.startsWith(INSTANCE_AUTOSAVE_PREFIX)
      ) {
        return;
      }
      void refreshRecoveryQueue();
    };
    const onPageShow = (ev: PageTransitionEvent) => {
      if (ev.persisted) {
        releaseWebLock();
        releaseWebLock = acquireInstanceWebLock(instanceIdRef.current);
        heartbeatInstance(instanceIdRef.current);
        void refreshRecoveryQueue();
      }
    };

    let bc: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== 'undefined') {
      try {
        bc = new BroadcastChannel('free2dcad_instances_v1');
        bc.onmessage = (ev: MessageEvent) => {
          const msg = ev.data as { type?: string; id?: string; bootSeq?: number } | null;
          if (!msg) return;
          if (msg.type === 'WHO_IS_ALIVE') {
            heartbeatInstance(instanceIdRef.current);
            bc?.postMessage({ type: 'I_AM_ALIVE', id: instanceIdRef.current, bootSeq });
            return;
          }
          if (msg.id !== instanceIdRef.current) return;
          if (msg.type === 'HELLO') {
            bc?.postMessage({ type: 'CLAIM', id: instanceIdRef.current, bootSeq });
          } else if (msg.type === 'CLAIM' && typeof msg.bootSeq === 'number' && msg.bootSeq < bootSeq) {
            releaseWebLock();
            instanceIdRef.current = rotateInstanceId(instanceIdRef.current);
            releaseWebLock = acquireInstanceWebLock(instanceIdRef.current);
          }
        };
        bc.postMessage({ type: 'HELLO', id: instanceIdRef.current, bootSeq });
        bc.postMessage({ type: 'WHO_IS_ALIVE', id: instanceIdRef.current, bootSeq });
      } catch {
        bc = null;
      }
    }

    const onPageHide = () => {
      if (discardedOnWindowCloseRef.current) {
        unmarkLiveInstance(instanceIdRef.current);
      } else if (anyDirtyRef.current) {
        writeAutosaveIfNewer(undefined, true);
        unmarkLiveInstance(instanceIdRef.current);
      } else {
        // Only releases THIS window's own live slot; any detached `rec_...` boot recovery snapshot stays safe!
        void clearOwnRecoveryCopy(true);
      }
      releaseWebLock();
    };
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    window.addEventListener('storage', onStorage);
    window.addEventListener('blur', onBlurFlush);
    window.addEventListener('desk2d:flush-autosave', onNativeFlushAutosave);
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      window.clearTimeout(postGraceTimer);
      window.clearInterval(hbTimer);
      if (idbAutosaveTimerRef.current !== null) {
        window.clearTimeout(idbAutosaveTimerRef.current);
        idbAutosaveTimerRef.current = null;
      }
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('blur', onBlurFlush);
      window.removeEventListener('desk2d:flush-autosave', onNativeFlushAutosave);
      document.removeEventListener('visibilitychange', onVisChange);
      releaseWebLock();
      try {
        bc?.close();
      } catch {
        // ignore
      }
    };
  }, [writeAutosaveIfNewer, clearOwnRecoveryCopy, refreshRecoveryQueue, initialInstanceState.detachedId]);

  const dirtyTabsKey = tabs
    .map((t) => `${t.tabId}:${t.dirty || t.beditSession?.dirty ? 1 : 0}:${t.editRevision}`)
    .join('|');

  useEffect(() => {
    discardedOnWindowCloseRef.current = false;
    const anyDirty = tabsRef.current.some((t) => t.dirty || Boolean(t.beditSession?.dirty));
    const hasStaleSavedTab = Array.from(savedRevisionsRef.current.keys()).some((id) => {
      const snap = tabSnapshotsRef.current.get(id);
      return !snap || !snap.dirty;
    });
    if (!anyDirty) {
      // All tabs returned to their saved state (e.g. Undo/Redo back to the file): clear this window's own
      // recovery copy immediately (O(1) localStorage + async strict IDB delete) without blocking Undo.
      if (hasStaleSavedTab || ownAutosaveWrittenRef.current) {
        void clearOwnRecoveryCopy();
      }
      return;
    }
    const activeSnap = tabSnapshotsRef.current.get(currentTab.tabId);
    const activeNeedsSave = Boolean(
      activeSnap && activeSnap.dirty && activeSnap.editRevision > (savedRevisionsRef.current.get(currentTab.tabId) ?? 0),
    );
    if (!activeNeedsSave && !hasStaleSavedTab) return;
    const timer = window.setTimeout(() => {
      writeAutosaveIfNewer(hasStaleSavedTab ? undefined : currentTab.tabId);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [dirtyTabsKey, currentTab.tabId, writeAutosaveIfNewer, clearOwnRecoveryCopy]);

  useEffect(() => {
    const leavingTabId = currentTab.tabId;
    return () => {
      writeAutosaveIfNewer(leavingTabId, true);
    };
  }, [currentTab.tabId, writeAutosaveIfNewer]);

  // Native PWA File Handling API (`launchQueue`) startup file open (`.dwg` / `.dxf` / `.f2d`)
  const loadImportedFileRef = useRef(loadImportedFile);
  loadImportedFileRef.current = loadImportedFile;

  // ---- seneste-filer-web: Recent Drawings (browser edition) --------------------------------------------------------
  const recentDrawingsOnly = useMemo(() => recentEntries.filter((e) => e.kind === 'drawing'), [recentEntries]);
  const recentTemplates = useMemo(() => recentEntries.filter((e) => e.kind === 'template'), [recentEntries]);
  rememberOpenedRef.current = (file, origin, hash, tabId) => {
    if (!recentDrawingsAvailable() || !recentKindOf(file.name)) return;
    const via = recentOpenRef.current.get(file);
    void (async () => {
      let handle = via?.handle;
      if (!handle && origin?.handle) {
        const dropped = await origin.handle.catch(() => null);
        if (dropped?.kind === 'file') handle = dropped as FileSystemFileHandle;
      }
      const small = file.size <= COPY_MAX_BYTES;
      // A file read from disk is copied, so the copy stays when the file is moved or changed.
      const bytes = small && !via?.copy ? new Blob([await file.arrayBuffer()]) : undefined;
      const result = await rememberRecentDrawing({
        name: file.name,
        how: via?.entry && !via.copy ? via.entry.how : 'opened',
        handle,
        bytes,
        hash: hash ?? (small ? await fileFingerprint(file) : null),
        fileTime: file.lastModified,
        fromEntry: via?.copy ? via.entry?.id : undefined,
      });
      if (result.newer) setRecentNewer({ tabId, entry: result.newer, name: file.name, fileTime: file.lastModified });
    })().catch(() => undefined);
  };

  /** Open… : the browser's own dialog where there is one (Edge, Chrome), so Recent Drawings can open the file itself. */
  openFilesDialogRef.current = (onCancel?: () => void) => {
    const pick = (window as { showOpenFilePicker?: (o: unknown) => Promise<FileSystemFileHandle[]> }).showOpenFilePicker;
    if (getTauriInvoke() || typeof pick !== 'function') {
      fileInputRef.current?.click();
      return;
    }
    void (async () => {
      let handles: FileSystemFileHandle[];
      try {
        handles = await pick.call(window, {
          multiple: true,
          types: [{ description: trUi('Drawings and pictures', uiLang), accept: { 'application/octet-stream': OPEN_FILE_EXTENSIONS } }],
        });
      } catch (error) {
        // Cancelled by the user: nothing to do. Refused by a policy, a tool or an older browser: the classic dialog.
        if ((error as Error)?.name === 'AbortError' && !/intercept/i.test(String((error as Error)?.message))) { onCancel?.(); return; }
        fileInputRef.current?.click();
        return;
      }
      const files: File[] = [];
      for (const handle of handles) {
        try {
          const file = await handle.getFile();
          recentOpenRef.current.set(file, { handle });
          files.push(file);
        } catch { /* a file that went away between choosing and reading is left out */ }
      }
      if (!files.length) { onCancel?.(); return; }
      startNewOpenRef.current();
      await openFilesTogether(files, (f) => f.name, (f) => f, (f, pictures) => loadImportedFileRef.current(f, undefined, false, pictures), sameDroppedFile);
    })();
  };

  const openRecentFile = useCallback(async (file: File, entry: RecentEntry, copy: boolean, forceNew = false) => {
    recentOpenRef.current.set(file, { handle: copy ? undefined : entry.handle, entry, copy });
    setRecentProblem(null);
    setRecentNewer(null);
    markDirectFile();
    startNewOpenRef.current();
    const before = new Set(tabsRef.current.map((t) => t.tabId));
    await loadImportedFileRef.current(file, undefined, forceNew);
    // The new tab reaches tabsRef with the next render.
    let created: DocTabState | undefined;
    for (let frame = 0; frame < 12 && !created; frame++) {
      created = tabsRef.current.find((t) => !before.has(t.tabId) && t.sourceFileName === file.name);
      if (!created) await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    if (!created || entry.kind !== 'drawing') return;
    if (copy) {
      // A copy of a download is the downloaded file: Ctrl+S without changes downloads nothing again.
      if (entry.how === 'downloaded') downloadedRef.current.set(created.tabId, { name: file.name, rev: created.editRevision });
      setFileNotice(trFmt('Opened the local copy of “{name}” kept in this browser (saved {time}). The file itself was not opened.',
        { name: file.name, time: recentTimeText(entry.copyAt ?? entry.at, uiLang, Date.now(), true, 'medium') }, uiLang));
    }
  }, [markDirectFile, uiLang]);

  /** One click on a Recent Drawings line: the file itself, else the local copy; a moved file asks first. */
  const openRecent = useCallback(async (entry: RecentEntry) => {
    const read = await readRecent(entry);
    if (read.kind === 'file') return openRecentFile(read.file, entry, false);
    if (read.kind === 'copy') return openRecentFile(read.file, entry, true);
    markDirectFile();
    setRecentProblem({ entry, kind: read.kind });
  }, [openRecentFile, markDirectFile]);
  useEffect(() => {
    const win = window as unknown as {
      launchQueue?: { setConsumer: (fn: (params: { files?: Array<{ getFile: () => Promise<File> }> }) => void) => void };
    };
    if (win.launchQueue?.setConsumer) {
      win.launchQueue.setConsumer((launchParams) => {
        const handles = launchParams?.files ?? [];
        if (handles.length > 0) startNewOpenRef.current();
        void (async () => {
          for (const h of handles) {
            try {
              const f = await h.getFile();
              markDirectFile();
              await loadImportedFileRef.current(f);
            } catch {
              // ignore unreadable launch handle
            }
          }
        })();
      });
    }
  }, []);

  // Guard window-level dragover/drop so WebView2 / browsers never navigate away when files are dropped anywhere on the window
  useEffect(() => {
    const onWindowDragOver = (e: DragEvent) => {
      if (hasFileDragPayload(e.dataTransfer)) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      }
    };
    const onWindowDrop = (e: DragEvent) => {
      if (hasFileDragPayload(e.dataTransfer)) {
        e.preventDefault();
      }
      fileDragDepthRef.current = 0;
      setIsFileDragActive(false);
    };
    const onWindowBlur = () => {
      fileDragDepthRef.current = 0;
      setIsFileDragActive(false);
    };
    window.addEventListener('dragover', onWindowDragOver);
    window.addEventListener('drop', onWindowDrop);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('dragover', onWindowDragOver);
      window.removeEventListener('drop', onWindowDrop);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, []);

  const restoreInFlightRef = useRef(false);
  /**
   * gendan-besked-01: restores the chosen drawings (one line on the start card, or all of them). The untouched start
   * drawing gives way, a drawing Desk2D named itself gets a free name when it would share a tab name, and every
   * restored tab is marked unsaved. A copy is removed (or shrunk to the drawings left in it) only once this window's
   * own recovery copy holds the restored drawings; a damaged copy is never deleted here.
   */
  const restoreRecoveryRows = useCallback(async (selected: readonly RecoveryRow<AnyRecoverableAutosave>[]) => {
    if (restoreInFlightRef.current || selected.length === 0) return;
    restoreInFlightRef.current = true;
    setRecoveryBusy(true);
    setRecoveryStatus({ kind: 'busy', text: trUi('Restoring…', uiLang, 'recovery') });
    // Let the card show "Restoring…" before a large copy is read and parsed.
    await new Promise<void>((resolve) => requestAnimationFrame(() => window.setTimeout(resolve, 0)));
    const canvas = canvasRef.current;
    const cw = canvas?.clientWidth || 900;
    const ch = canvas?.clientHeight || 600;
    const prepareDoc = (rawDoc: string, fallbackName: string): CadDocument => {
      const { doc: d, sourceFileName } = deserializeAutosaveProject(rawDoc, fallbackName);
      // Keep the tab's original file name (and so its save format, e.g. .dxf) across the restore.
      rememberAutosaveFileName(d, sourceFileName);
      d.camera = fitCameraForDoc(d, cw, ch);
      return d;
    };
    /** Every drawing of a copy at its own position; a damaged member of a bundle is null. Throws when unreadable. */
    const parseMembers = (raw: string, fallbackName: string): Array<CadDocument | null> => {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.format === 'Free2dCadAutosaveMultiTab' && Array.isArray(parsed.docs)) {
        const docs = parsed.docs.map((item: unknown) => {
          if (typeof item !== 'string') return null;
          try {
            return prepareDoc(item, fallbackName);
          } catch {
            return null;
          }
        });
        if (!docs.some(Boolean)) throw new Error('Empty or fully corrupt multi-tab autosave bundle.');
        return docs;
      }
      return [prepareDoc(raw, fallbackName)];
    };
    try {
      const liveNow = readLiveInstances();
      const groups = new Map<string, { slot: AnyRecoverableAutosave; indices: Set<number> }>();
      for (const row of selected) {
        const g = groups.get(row.slot.id) ?? { slot: row.slot, indices: new Set<number>() };
        g.indices.add(row.index);
        groups.set(row.slot.id, g);
      }
      const restored: Array<{ doc: CadDocument; slot: AnyRecoverableAutosave; index: number }> = [];
      const damagedNames: string[] = [];
      const newlyDamaged: string[] = [];
      const slotTexts = new Map<string, { text: string; members: number }>();
      let skippedMembers = 0;
      for (const { slot, indices } of groups.values()) {
        if (slot.id in liveNow) continue;
        let text: string;
        try {
          text = await readAutosaveRawText(slot.raw);
        } catch {
          damagedNames.push(slot.name || slot.id);
          continue;
        }
        let members: Array<CadDocument | null>;
        try {
          members = parseMembers(text, slot.name || 'Autosave_Restored');
        } catch {
          damagedNames.push(slot.name || slot.id);
          newlyDamaged.push(slot.id);
          continue;
        }
        slotTexts.set(slot.id, { text, members: members.length });
        for (const i of [...indices].sort((a, b) => a - b)) {
          const d = members[i];
          if (d) restored.push({ doc: d, slot, index: i });
          else skippedMembers++;
        }
      }
      if (newlyDamaged.length) setDamagedSlotIds((prev) => new Set([...prev, ...newlyDamaged]));
      for (const name of damagedNames) appendLogs([`Restore Autosave: "${name}" is damaged and cannot be opened; it was kept.`]);
      if (restored.length === 0) {
        const name = damagedNames[0] ?? selected[0].name;
        setRecoveryStatus({
          kind: 'error',
          text: formatUi(trUi('{name} is damaged and cannot be opened. It is kept: you can discard it.', uiLang, 'recovery'), { name }),
        });
        return;
      }

      // Tab names: the untouched start drawing gives way; Desk2D's own names (Drawing1 …) never repeat a tab name.
      const replaceStart = isUntouchedStartTab(tabs, initialTabId);
      const openNames = (replaceStart ? [] : tabs).map((t) => t.sourceFileName ?? formatDrawingFileName(t.doc.name, defaultDrawingFormat));
      const renames = restoredDrawingNames(openNames, restored.map((r) => ({ docName: r.doc.name, fileName: autosaveFileNameOf(r.doc) })), uiLang);
      restored.forEach((r, i) => {
        const next = renames[i];
        if (!next) return;
        const oldFile = autosaveFileNameOf(r.doc);
        const renamed = { ...r.doc, name: next };
        rememberAutosaveFileName(renamed, oldFile ? next + (/\.[^.]+$/.exec(oldFile)?.[0] ?? '') : undefined);
        r.doc = renamed;
      });
      const restoredDocs = restored.map((r) => r.doc);
      const newTabs = restoredDocs.map((d) => {
        const file = autosaveFileNameOf(d);
        const rt = isUntitledDrawingName(d.name) && (!file || isUntitledDrawingName(file, ['f2d', 'dxf', 'dwg']))
          ? makeNewDrawingTab(d, file ?? formatDrawingFileName(d.name, defaultDrawingFormat))
          : makeFreshTab(d, file);
        rt.dirty = true;
        // Start restored tabs at editRevision = 1 so they are immediately tracked for durable autosave!
        rt.editRevision = 1;
        return rt;
      });

      // Persist this window's own copy FIRST; only then may a source copy shrink or go.
      const fullyUsed = [...groups.values()].filter(({ slot }) => {
        const t = slotTexts.get(slot.id);
        return Boolean(t) && restored.filter((r) => r.slot.id === slot.id).length === t!.members;
      });
      const heavy = restoredDocs.some((d) => isHeavyAutosaveDoc(d)) ||
        [...tabSnapshotsRef.current.values()].some((snap) => snap.dirty && isHeavyAutosaveDoc(snap.doc));
      const durablePayload = buildWindowAutosavePayload(restoredDocs);
      let persistedOwn = false;
      let durableOwn = false;
      if (durablePayload !== null) {
        if (heavy) {
          persistedOwn = await writeLargeAutosaveIdb(instanceIdRef.current, durablePayload.docName, durablePayload.serialized);
          durableOwn = persistedOwn;
          if (persistedOwn) releaseInstanceAutosave(instanceIdRef.current);
        } else {
          const replaceable = fullyUsed[0]?.slot.id ?? null;
          const written = writeRecoveryCopy(instanceIdRef.current, durablePayload.docName, durablePayload.serialized, { replaceSlotId: replaceable });
          // The source copies go only after this window's durable copy is committed: a crash in between must not leave
          // the restored drawings only in localStorage, which reaches the disk up to a minute later. Either copy alone
          // keeps them (localStorage full, or a window without IndexedDB).
          const durableOk = await written.durable;
          durableOwn = durableOk;
          persistedOwn = written.local || durableOk;
        }
      }
      if (persistedOwn) {
        ownAutosaveWrittenRef.current = true;
        for (const [id, snap] of tabSnapshotsRef.current.entries()) {
          if (snap.dirty) savedRevisionsRef.current.set(id, snap.editRevision);
        }
        for (const rt of newTabs) savedRevisionsRef.current.set(rt.tabId, rt.editRevision);
      }

      const restoredKeys = new Set(selected.filter((r) => restored.some((x) => x.slot.id === r.slot.id && x.index === r.index)).map((r) => r.key));
      for (const { slot } of groups.values()) {
        const t = slotTexts.get(slot.id);
        const used = new Set(restored.filter((r) => r.slot.id === slot.id).map((r) => r.index));
        if (!t || used.size === 0) continue;
        if (!persistedOwn || slot.id === instanceIdRef.current) {
          // Storage full: keep the copy untouched; hide only the drawings now open in this window.
          for (const key of restoredKeys) if (key.startsWith(`${slot.id}|`)) dismissedRowKeysRef.current.add(key);
          continue;
        }
        let rest: string | null;
        try {
          rest = bundleWithout(t.text, used);
        } catch {
          rest = null;
        }
        if (rest === null) {
          dismissedRecoveryIdsRef.current.add(slot.id);
          // Write a durable tombstone only when the new window's copy is durably confirmed; otherwise plain delete so
          // a crash before localStorage flushes cannot hide the old localStorage copy (a duplicate beats lost work).
          await deleteRecoveryCopy(slot.id, t.text, undefined, undefined, { writeTombstone: durableOwn });
          continue;
        }
        const infos = slot.drawings ?? drawingsOfRaw(t.text) ?? [];
        const label = labelFor(drawingsWithout(infos, used));
        const ok = await rewriteRecoveryCopy(slot.id, label, rest, slot.updatedAt);
        if (!ok) for (const key of restoredKeys) if (key.startsWith(`${slot.id}|`)) dismissedRowKeysRef.current.add(key);
      }
      setRecoveryRowsRev((n) => n + 1);
      void refreshRecoveryQueue();

      setTabs((prev) => {
        const base = isUntouchedStartTab(prev, initialTabId) ? [] : prev;
        const next = [...base, ...newTabs];
        setActiveTabIdx(base.length);
        return next;
      });
      clearAllCommands();
      // Restoring from the start card answers it like Skip: the chosen language stays, nothing else changes.
      if (welcome && !welcome.manual) {
        keepWelcomeLanguage();
        saveDefaults({ ...defaults, language: welcome.draft.language });
      }
      setRecoveryView('closed');
      setRecoveryStatus(null);

      progress('recovered');
      const lines: string[] = [
        restoredDocs.length === 1
          ? `Restored autosaved drawing "${restoredDocs[0].name}" (${restoredDocs[0].entities.length === 1 ? '1 object' : `${restoredDocs[0].entities.length} objects`}).`
          : `Restored ${restoredDocs.length} autosaved drawings (${restoredDocs.map((d) => `"${d.name}"`).join(', ')}).`,
      ];
      if (skippedMembers > 0) {
        lines.push(skippedMembers === 1
          ? 'Skipped 1 damaged drawing inside the recovery copy.'
          : `Skipped ${skippedMembers} damaged drawings inside the recovery copy.`);
      }
      if (!persistedOwn) {
        lines.push('Storage is full: the recovery copy is kept until you save the restored drawings (Ctrl+S).');
        setRecoveryNotice('Storage is full: the restored drawings have no new recovery copy yet. Save them (Ctrl+S).');
      }
      const waiting = recoveryRowsList.filter((r) => !selected.some((s) => s.key === r.key)).length;
      if (waiting > 0) {
        lines.push(waiting === 1
          ? '1 more unsaved drawing is waiting: open the list with the button in the tab bar.'
          : `${waiting} more unsaved drawings are waiting: open the list with the button in the tab bar.`);
      }
      appendLogs(lines);
      void refreshRecoveryQueue();
    } catch (err) {
      appendLogs([`Restore Autosave failed: ${(err as Error).message}`]);
      setRecoveryStatus({ kind: 'error', text: formatUi(trUi('Could not restore: {error}', uiLang, 'recovery'), { error: (err as Error).message }) });
    } finally {
      restoreInFlightRef.current = false;
      setRecoveryBusy(false);
    }
  }, [tabs, initialTabId, defaultDrawingFormat, uiLang, buildWindowAutosavePayload, clearAllCommands, appendLogs, welcome, defaults,
    saveDefaults, keepWelcomeLanguage, recoveryRowsList, refreshRecoveryQueue]);

  /** Discard one drawing for good (the user confirmed it on the card). The rest of its copy stays recoverable. */
  const discardRecoveryRow = useCallback(async (row: RecoveryRow<AnyRecoverableAutosave>) => {
    if (restoreInFlightRef.current) return;
    restoreInFlightRef.current = true;
    setRecoveryBusy(true);
    try {
      const slot = row.slot;
      let text: string | null = null;
      try {
        text = await readAutosaveRawText(slot.raw);
      } catch {
        text = null;
      }
      let rest: string | null = null;
      if (text !== null) {
        try {
          rest = bundleWithout(text, new Set([row.index]));
        } catch {
          rest = null; // unreadable: the whole copy is this one damaged line
        }
      }
      let removed = true;
      if (rest === null) {
        dismissedRecoveryIdsRef.current.add(slot.id);
        // Discard removes the durable copy too, so it never comes back after a crash (gendan-varig-kopi-01).
        await deleteRecoveryCopy(slot.id, text ?? undefined);
      } else {
        const infos = slot.drawings ?? drawingsOfRaw(text ?? '') ?? [];
        const label = labelFor(drawingsWithout(infos, new Set([row.index])));
        removed = await rewriteRecoveryCopy(slot.id, label, rest, slot.updatedAt);
      }
      if (removed) {
        appendLogs([`Restore Autosave: discarded the unsaved drawing "${row.name}".`]);
        setRecoveryStatus(null);
      } else {
        setRecoveryStatus({ kind: 'error', text: formatUi(trUi('Could not restore: {error}', uiLang, 'recovery'), { error: 'storage' }) });
      }
      setRecoveryRowsRev((n) => n + 1);
      await refreshRecoveryQueue();
    } finally {
      restoreInFlightRef.current = false;
      setRecoveryBusy(false);
    }
  }, [appendLogs, refreshRecoveryQueue, uiLang]);
  const handleRestoreAutosave = useCallback(() => {
    setRecoveryStatus(null);
    setRecoveryView('open');
  }, []);

  // Settings & Layer updaters
  const updateSettings = useCallback(
    (patch: Partial<DrawingSettings>, opts?: UnitChangeOptions) => {
      let promptUnits: CadUnit | null = null;
      const changedUnit = patch.units !== undefined && patch.units !== doc.settings.units;
      const scaleChanged =
        patch.annotativeScale !== undefined &&
        Math.abs(patch.annotativeScale - getActiveAnnotationScale(doc)) > 1e-9;
      commitDocChange((d) => {
        const { annotativeScale: nextAnnoScale, ...restPatch } = patch;
        const res = applyUnitChange(d, restPatch, opts);
        if (res.needsStylePrompt && patch.units) {
          promptUnits = patch.units;
        }
        return nextAnnoScale !== undefined && Math.abs(nextAnnoScale - getActiveAnnotationScale(res.doc)) > 1e-9
          ? applyAnnotationScale(res.doc, nextAnnoScale)
          : res.doc;
      }, changedUnit || scaleChanged, changedUnit || scaleChanged ? { undoLabel: 'Units & Styles' } : undefined);
      if (promptUnits) {
        const targetUnit = promptUnits as CadUnit;
        const msg = trFmt(
          'Units set to {units}. Coordinates are unchanged.',
          { units: targetUnit },
          uiLang,
        );
        unitStyleNoticeRef.current = { notice: msg, tabId: currentTab.tabId, from: doc.settings.units, units: targetUnit };
        setFileNotice(msg);
      }
      if (changedUnit && patch.units && hasManualDimensionText(doc)) {
        appendLogs(['Check manual dimension text. It was left unchanged.']);
      }
    },
    [commitDocChange, currentTab.tabId, doc, appendLogs, uiLang],
  );

  const updateOsnap = useCallback(
    (patch: Partial<OsnapModes>) => {
      commitDocChange(
        (d) => ({ ...d, settings: { ...d.settings, osnapModes: { ...d.settings.osnapModes, ...patch } } }),
        false,
      );
    },
    [commitDocChange],
  );

  const updateDimStyle = useCallback(
    (patch: Partial<DimStyle>) => {
      commitDocChange((d) => upsertDimStyle(d, { ...d.dimStyle, ...patch }, true), true, { undoLabel: 'Dimension Styles' });
    },
    [commitDocChange],
  );

  const closeTabRef = useRef<(idx: number) => void>(() => {});

  /** The Layers/Properties control the mouse pressed last: Esc on it cancels in the drawing, as in the Ribbon. */
  const sidePanelPointerControlRef = useRef<Element | null>(null);
  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target instanceof Element ? e.target : null;
      sidePanelPointerControlRef.current = t?.closest('[data-side-panel] :is(button, a, [role="button"], input)') ?? null;
    };
    // Moving on with Tab hands the control to the keyboard again.
    const onTab = (e: KeyboardEvent) => { if (e.key === 'Tab') sidePanelPointerControlRef.current = null; };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onTab, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onTab, true);
    };
  }, []);

  // Global CAD Keyboard Shortcuts & Seamless CLI Capture!
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Chromium autofill dispatches synthetic keydown events with `e.key === undefined`
      if (typeof e.key !== 'string') return;
      const k = e.key.toLowerCase();

      // Always intercept Ctrl+N / Cmd+N and Ctrl+W / Cmd+W before modal/input guards so standalone App windows
      // (--app / PWA / Tauri) open/close drawing tabs instead of spawning or closing browser windows!
      if (e.defaultPrevented) return;
      if (confirmRequest || downloadQuestion || closeConfirmState || windowClosePrompt || commaQuestion) {
        if ((e.ctrlKey || e.metaKey) && ['n', 'w', 's'].includes(k)) e.preventDefault();
        if (windowClosePrompt && e.key === 'Escape') {
          e.preventDefault();
          void windowCloseControllerRef.current?.handleStay();
        } else if (closeConfirmState && e.key === 'Escape') {
          e.preventDefault();
          setCloseConfirmState(null);
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && k === 'n') {
        e.preventDefault();
        if (!dialog) {
          handleNewBlankDrawing();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && k === 'w') {
        e.preventDefault();
        if (!dialog) {
          closeTabRef.current(safeIdx);
        }
        return;
      }

      // Docked parametric panels are non-modal: canvas shortcuts (Ctrl+Z, Enter, Delete, F-keys, CLI typing) keep
      // working while they are open; Escape cancels an active command first and closes the panel otherwise.
      const dockedPanelOpen = dialog === 'parameters' || dialog === 'constraints';
      const control = e.target instanceof HTMLElement ? e.target : null;
      const numberField = control instanceof HTMLInputElement && control.hasAttribute('data-number-input');
      const inPanel = modalUndo || (dockUndo && control?.closest('.tool-dock'));
      const shortcut = (e.ctrlKey || e.metaKey) && !e.altKey;
      const undoKey = shortcut && !e.shiftKey && k === 'z';
      const redoKey = shortcut && (k === 'y' || (k === 'z' && e.shiftKey));
      const plainU = !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing && k === 'u';
      // Native list type-ahead owns U, even when a mouse click would otherwise route it to the CLI.
      if (plainU && control instanceof HTMLSelectElement && (modalUndo || control.closest('.tool-dock'))) return;
      const textField = control?.isContentEditable || control?.matches(
        'textarea, input:not([type=checkbox],[type=radio],[type=range],[type=color],[type=button])',
      );
      if (inPanel && (numberField || (modalUndo && !textField)) &&
          (undoKey || redoKey || (plainU && (numberField || !(control instanceof HTMLInputElement))))) {
        e.preventDefault();
        // NumberInput holds its own formatted draft while focused. Release it before restoring the step.
        if (numberField) {
          control.blur();
          requestAnimationFrame(() => { if (control.isConnected && document.activeElement === document.body) control.focus({ preventScroll: true }); });
        }
        if (redoKey) handleRedo();
        else handleUndo();
        return;
      }
      if (dialog && !dockedPanelOpen) {
        if (e.key === 'Escape') {
          // Feedback with typed input asks "Discard your feedback?" first; Esc on that question keeps editing.
          if (dialog === 'feedback' && interceptFeedbackDismiss()) {
            e.preventDefault();
            return;
          }
          if (dialog === 'block') setBlockCreateDraft(null);
          if (dialog === 'mtext') {
            setMtextDraft(null);
            clearDialogDraft('MTEXT');
          }
          setDialog(null);
          setDialogTab(undefined);
          setRenameTabId(null);
          return;
        }
        return;
      }

      // Alt+M (shown on the card): move the keyboard into a message from Desk2D, wherever focus is.
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && k === 'm') {
        const first = document.querySelector<HTMLButtonElement>('[data-testid="app-message"] button');
        if (first?.getClientRects().length) {
          e.preventDefault();
          first.focus();
          return;
        }
      }
      // Browser-safe shortcuts for standard browser tabs (where Chromium reserves Ctrl+N / Ctrl+W): Alt+N / Alt+W
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && k === 'n') {
        e.preventDefault();
        handleNewBlankDrawing();
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && k === 'w') {
        e.preventDefault();
        closeTabRef.current(safeIdx);
        return;
      }

      const target = e.target instanceof Element ? (e.target as HTMLElement) : null;
      const inAiDock = Boolean(target?.closest('.ai-dock'));
      const inSideDock = Boolean(target?.closest('.cad-dock-panel'));
      const NON_TEXT_INPUT_TYPES = new Set([
        'checkbox',
        'radio',
        'color',
        'range',
        'file',
        'button',
        'submit',
        'reset',
        'image',
      ]);
      const isTextInput = Boolean(
        target &&
          (target.tagName === 'TEXTAREA' ||
            target.isContentEditable ||
            (target.tagName === 'INPUT' &&
              !NON_TEXT_INPUT_TYPES.has(((target as HTMLInputElement).type || 'text').toLowerCase()))),
      );
      const isNonTextInput = Boolean(
        target &&
          target.tagName === 'INPUT' &&
          NON_TEXT_INPUT_TYPES.has(((target as HTMLInputElement).type || 'text').toLowerCase()),
      );
      const isSelectInput = Boolean(target && target.tagName === 'SELECT');
      const onPointerFocusedHeaderBtn = Boolean(
        target &&
          target.tagName === 'BUTTON' &&
          target.closest('.cad-header, .cad-ribbon') &&
          // data-d2d-pointer-focus: focus handed back after a mouse close (see Dialogs.tsx); the key press itself
          // already makes the button :focus-visible.
          (!target.matches?.(':focus-visible') || target.hasAttribute('data-d2d-pointer-focus')),
      );
      // A panel button or dropdown (Layers ☀/❄/🔒, a symbol tile, Properties, Academy …) focused by a mouse click: like
      // the Ribbon, its keys belong to the command line, so LINE + Enter starts LINE and typed x,y answers the running
      // command. A keyboard user who tabbed to the button keeps Enter and Space on it (lagpanel-fokus-01).
      const onPointerFocusedCommandBtn = onPointerFocusedHeaderBtn || isMouseFocusedPanelControl(target);
      const onInteractiveControl =
        Boolean(
          target &&
            !onPointerFocusedCommandBtn &&
            (target.tagName === 'BUTTON' ||
              target.tagName === 'A' ||
              target.getAttribute('role') === 'button' ||
              target.getAttribute('role') === 'tab' ||
              (target.tagName === 'TR' && target.hasAttribute('tabindex')) ||
              isNonTextInput),
        );
      const inCli = target === cliInputRef.current;
      // Treat an EMPTY CLI input as non-blocking so Ctrl+Z, Ctrl+Y, Delete, Ctrl+C/V/X/A, Ctrl+E & Space work seamlessly after typing commands!
      // Non-text inputs (checkbox/radio/color/range) and <select> NEVER block Ctrl+Z/Y/1/F/8 shortcuts.
      const cliEmpty = inCli && (cliInputRef.current?.value ?? '') === '';
      const blockedByInput = Boolean(isTextInput && !cliEmpty);

      // Keep Escape local to AI dock or side-dock text inputs (LayerManager / PropertiesPanel) so pressing Escape
      // while typing a layer name, attribute, or hyperlink blurs locally WITHOUT wiping canvas selection or commands!
      // Docked Parameters/Builder panel: Escape right after typing in a field only leaves the field (the typed text
      // is not lost); otherwise it closes the panel as usual.
      const inArrayToolDock = Boolean(target?.closest('[data-tool-panel="array"]'));
      // QuickCalc keeps its entries while closed, so one Esc in any of its fields closes it, as its ✕ promises.
      const inQuickCalcDock = Boolean(target?.closest('[data-tool-panel="calc"]'));
      // Find & Replace keeps what was typed for the session too, so one Esc closes it as well.
      const inFindDock = Boolean(target?.closest('[data-tool-panel="find"]'));
      // The style name is focused automatically. Escape closes the untouched form in one step.
      const inUntouchedDimStyle = target?.closest('[data-style-tab="dim"]') && (target as HTMLElement).dataset.d2dTyped !== '1';
      const inDockedPanelWithText = Boolean(
        target?.closest('.modal-docked') && isTextInput && (target as HTMLElement).dataset.d2dTyped === '1',
      );
      if ((inAiDock || (inSideDock && (isTextInput || (isSelectInput && !target?.closest('.tool-dock'))) && !inCli && !inArrayToolDock && !inQuickCalcDock && !inFindDock && !inUntouchedDimStyle) || inDockedPanelWithText) && e.key === 'Escape') {
        if (target instanceof HTMLElement && (isTextInput || isSelectInput)) {
          e.preventDefault();
          // Tool docks (QuickCalc/Find/etc.) keep focus on the dock shell so the next Esc closes the temporary dock.
          // Docked Layers & Properties fields blur back to the drawing (matching DraftTextField & DraftNumberInput)
          // so the next Esc clears the canvas selection while leaving the docked panel open.
          const toolDockHost = target.closest<HTMLElement>('.tool-dock');
          if (toolDockHost) {
            toolDockHost.focus({ preventScroll: true });
          } else if (cliInputRef.current && target.closest('[data-side-panel="layers"], [data-side-panel="props"]')) {
            cliInputRef.current.focus({ preventScroll: true });
          } else {
            target.blur();
          }
        }
        return;
      }

      if (e.key === 'Escape' && target?.closest('.command-outcome-bar')) {
        e.preventDefault();
        setCommandOutcome((prev) => prev?.cmd === 'HATCHLEAKS' ? null : outcomeAfterEscape(prev));
        setUxOverlay((prev) => {
          const next = (prev?.gapFor?.whenIdle || prev?.gapFor?.command === 'HATCHLEAKS') ? withoutGapMarks(prev) : prev;
          return next?.flash ? { ...next, flash: null } : next;
        });
        cliInputRef.current?.focus({ preventScroll: true });
        return;
      }

      // Function keys (AutoCAD standards!)
      if (e.key === 'F1') { e.preventDefault(); openModal('help'); return; }
      if (e.key === 'F2') { e.preventDefault(); setCliHistoryExpanded((v) => !v); return; }
      if (e.key === 'F3') { e.preventDefault(); showAcademyFilmForButtonRef.current('OSNAP'); const patch = { osnapEnabled: !doc.settings.osnapEnabled }; updateSettings(patch); appendLogs(draftingToggleLogLines(doc.settings, patch)); return; }
      if (e.key === 'F5') {
        e.preventDefault();
        runCommandByName('ISOPLANE', false, undefined, 'shortcut');
        return;
      }
      if (e.key === 'F6') {
        e.preventDefault();
        runCommandByName('CONSTRAINTINFER', false, undefined, 'shortcut');
        return;
      }
      if (e.key === 'F7') { e.preventDefault(); const patch = { gridVisible: !doc.settings.gridVisible }; updateSettings(patch); appendLogs(draftingToggleLogLines(doc.settings, patch)); return; }
      if (e.key === 'F8') { e.preventDefault(); const patch = { ortho: !doc.settings.ortho, polar: doc.settings.ortho ? doc.settings.polar : false }; updateSettings(patch); appendLogs(draftingToggleLogLines(doc.settings, patch)); return; }
      if (e.key === 'F9') { e.preventDefault(); const patch = { snapEnabled: !doc.settings.snapEnabled }; updateSettings(patch); appendLogs(draftingToggleLogLines(doc.settings, patch)); return; }
      if (e.key === 'F10') { e.preventDefault(); const patch = { polar: !doc.settings.polar, ortho: doc.settings.polar ? doc.settings.ortho : false }; updateSettings(patch); appendLogs(draftingToggleLogLines(doc.settings, patch)); return; }
      if (e.key === 'F11') { e.preventDefault(); const patch = { otrack: !doc.settings.otrack }; updateSettings(patch); appendLogs(draftingToggleLogLines(doc.settings, patch)); return; }
      if (e.key === 'F12') { e.preventDefault(); const patch = { dynInput: !doc.settings.dynInput }; updateSettings(patch); appendLogs(draftingToggleLogLines(doc.settings, patch)); return; }

      // Ctrl shortcuts
      if (e.ctrlKey || e.metaKey) {
        const k = e.key.toLowerCase();
        const hasOpenModalDialog =
          !dockedPanelOpen && Boolean(document.querySelector('dialog[open], [aria-modal="true"], [role="alertdialog"]'));
        if (k === 'e' && !blockedByInput) { e.preventDefault(); runCommandByName('ISOPLANE', false, undefined, 'shortcut'); return; }
        if (k === 'z' && !blockedByInput && !hasOpenModalDialog) { e.preventDefault(); e.shiftKey ? handleRedo() : handleUndo(); return; }
        if (k === 'y' && !blockedByInput && !hasOpenModalDialog) { e.preventDefault(); handleRedo(); return; }
        if (k === 's') {
          e.preventDefault();
          if (e.altKey) {
            handleSaveAll();
          } else if (e.shiftKey) {
            handleOpenSaveAs();
          } else {
            // A text typed in Properties was just put in the drawing (see DraftTextField): save the drawing as it is now.
            const latest = tabsRef.current.find((t) => t.tabId === currentTab.tabId) ?? currentTab;
            handleSaveProject(undefined, false, undefined, latest, false, true);
          }
          return;
        }
        if (k === 'o') { e.preventDefault(); openFilesDialogRef.current(); return; }
        if (k === 'p') { e.preventDefault(); openModal('plot'); return; }
        if (k === 'f' && !blockedByInput) { e.preventDefault(); openModal('find'); return; }
        // QuickCalc puts the keyboard in its own field when it opens and keeps what is typed there, so Ctrl+1 works
        // from its fields too (User Test R3 B-1). Fields the user types in (Layers, Properties ...) keep the
        // DEFECT-09 guard: Ctrl+F/1/8 never take over while typing there.
        if (k === '1' && (!blockedByInput || inQuickCalcDock)) {
          e.preventDefault();
          const willOpen = !showPropsPanelRef.current;
          const wasInProps = Boolean(target?.closest('[data-side-panel="props"]'));
          togglePropsPanel();
          if (willOpen) focusSidePanel('props', panelAutoHide.props && !isNarrowViewport ? 'panel' : 'control');
          else if (wasInProps || !target || target === document.body) cliInputRef.current?.focus({ preventScroll: true });
          return;
        }
        if (k === '8' && !blockedByInput) { e.preventDefault(); openModal('calc'); return; }
        if (k === 'a' && !blockedByInput) {
          e.preventDefault();
          if (doc.activeSpace !== 'model') {
            appendLogs(['SELECTALL: Switch to Model Space to select model geometry.']);
            return;
          }
          const visible = splitLocked(doc, doc.entities.filter((ent) => isEntityVisible(ent, doc)));
          setSelectedIds(new Set(visible.editable.map((ent) => ent.id)));
          // Ctrl+A leaves out objects on locked layers: say how many (laast-lag-besked-01).
          if (visible.locked.length > 0) {
            const line = lockedSkippedLine('SELECTALL', visible.locked.length);
            appendLogs([line]);
            publishOutcome({ cmd: 'SELECTALL', summary: line, tone: 'info', zero: true });
          }
          return;
        }
        if (k === 'c' && !blockedByInput) {
          if (hasOutcomeDetailsTextSelection(window.getSelection())) return;
          e.preventDefault();
          handleCopyClip();
          return;
        }
        if (k === 'x' && !blockedByInput) { e.preventDefault(); handleCutClip(); return; }
        // While a command waits for an answer, Ctrl+V on the command line pastes the text into it (not drawing objects).
        if (k === 'v' && !blockedByInput && !(inCli && activeCommand)) {
          const hasOwn = Boolean(clipboard && clipboard.entities.length > 0);
          if (doc.activeSpace === 'model' && (!hasOwn || ownCopyTextRef.current !== null)) {
            // Let the browser fire its paste event so the system clipboard can be read (no permission prompt).
            beginExternalPaste(hasOwn ? clipboard : null, hasOwn ? ownCopyTextRef.current : null);
            return;
          }
          e.preventDefault(); handlePasteClip(); return;
        }
      }

      if (e.key === 'Escape') {
        if (inQuickCalcDock) {
          // Close QuickCalc without cancelling a running command, and hand focus back to the command line.
          e.preventDefault();
          closeToolPanel();
          cliInputRef.current?.focus({ preventScroll: true });
          return;
        }
        // A focused list (select) holds nothing typed, so Esc closes the panel there too.
        if (activeCommand?.name !== 'UX_PICK' && target?.closest('.tool-dock') && (!isTextInput || inArrayToolDock || inFindDock || inUntouchedDimStyle)) {
          e.preventDefault();
          closeToolPanel();
          return;
        }
        // Layers and Properties close with Esc in the panel like QuickCalc, the same way as their ✕ and Ribbon
        // button. A running command and the selection stay, and the keyboard goes back to the command line.
        // A button the mouse just clicked (a layer's lock, a dock button) does not own Esc, as in the Ribbon:
        // Esc then cancels in the drawing and the panel stays open.
        const sidePanelId = target?.closest<HTMLElement>('[data-side-panel]')?.dataset.sidePanel;
        // Both marks mean "the mouse just pressed this": the panel's own (any button, link or field) and the shared
        // mouse-focus mark, which also hands that button's keys to the command line (lagpanel-fokus-01).
        const pointerFocusedControl = target === sidePanelPointerControlRef.current || isMouseFocusedPanelControl(target);
        if ((sidePanelId === 'layers' || sidePanelId === 'props') && !isTextInput && !isSelectInput && !pointerFocusedControl) {
          e.preventDefault();
          if (sidePanelId === 'layers') closeLayersPanel();
          else closePropsPanelByUser();
          cliInputRef.current?.focus({ preventScroll: true });
          return;
        }
        e.preventDefault();
        if (!isTextInput && cliInputRef.current?.value) cliActions.current?.clear();
        // The Calibrate Scale notice stays until it is closed (pdf-import-side-01): Esc with no command running closes it.
        const calibrateNotice = calibrateNoticeRef.current?.notice;
        if (!activeCommand && calibrateNotice) setFileNotice((shown) => (shown === calibrateNotice ? null : shown));
        handleEscapeKey();
        return;
      }

      // A dropdown chosen with the mouse hands letters, Enter and Space to the command line; arrows stay on it.
      if (!blockedByInput && (!isSelectInput || onPointerFocusedCommandBtn)) {
        if (e.key === 'Delete') {
          if (!e.repeat && !e.isComposing && !cliInputRef.current?.value && selectedIds.size > 0) {
            e.preventDefault();
            handleEraseSelected();
          }
          return;
        }
        // Focused outcome details list scrolls natively on Space / Shift+Space instead of repeating the last command.
        if (e.key === ' ' && target?.closest('.command-outcome-details')) return;
        // Skip Enter/Space when inside CLI since CommandBar's own onKeyDown submits them directly.
        // While a command waits for typed text (TEXT / ARCTEXT / GOTOURL, a field value after NAME=), a space belongs to the text:
        // move focus to the command line and let the space be typed there instead of acting as Enter.
        if (e.key === ' ' && !onInteractiveControl && !inCli && isCommandTextStep(activeCommandRef.current, cliInputRef.current?.value ?? '')) {
          cliInputRef.current?.focus();
          return;
        }
        if ((e.key === ' ' || e.key === 'Enter') && !onInteractiveControl && !inCli) {
          // A Ribbon button lets go of focus; a panel button hands it to the command line, so the user keeps a place.
          if (onPointerFocusedHeaderBtn && target instanceof HTMLElement) target.blur();
          else if (onPointerFocusedCommandBtn) cliInputRef.current?.focus({ preventScroll: true });
          e.preventDefault();
          if (cliInputRef.current?.value) cliActions.current?.submit(e.key === ' ');
          else handleCliSubmit('');
          return;
        }
        const stampingParts = activeCommand?.name === PLACE_ENTITIES_CMD && activeCommand.placeStamp && activeCommand.mode !== 'LEADER';
        const stampingBlock = activeCommand?.name === 'PLACEBLOCK' && (activeCommand.mode ?? 'PLACE') === 'PLACE';
        if (activeCommand && (stampingBlock || stampingParts) && !activeCommand.pointModifier &&
            !e.ctrlKey && !e.metaKey && !e.altKey && !cliInputRef.current?.value && !e.isComposing) {
          const pending = placeInstantKeyRef.current;
          const keys = pending?.after === activeCommand ? pending.keys : [];
          const letters = keys.map(key => key.letter).join('');
          if (k === 'r' || (stampingBlock && k === 'f')) {
            e.preventDefault();
            const instant = k === 'f' ? 'F' : e.shiftKey ? 'R-90' : 'R90';
            const result = handleCommandInputInSpace(activeCommand, instant, doc, null, 0);
            const { logs: lines, nextState } = result;
            if (!nextState || !lines?.length) {
              placeInstantKeyRef.current = null;
              applyActionResult(result);
              return;
            }
            applyActionResult({ ...result, logs: undefined });
            const logs = writeLogs(lines, false);
            const letter = k.toUpperCase();
            const prefix = placementPrefix(letters, letter, effectiveAliases);
            placeInstantKeyRef.current = {
              after: nextState, inCli, at: performance.now(), shown: '',
              keys: [...keys.slice(keys.length - prefix.length), { letter, before: activeCommand, logs }],
            };
            return;
          }
          if (pending && /^[a-z]$/i.test(e.key)) {
            // Show the possible word for editing. Orientation and history stay
            // untouched until submission, regardless of typing speed.
            // Include the last instant key even for a typo such as FOO.
            pending.shown = placementPrefix(letters, e.key, effectiveAliases) || letters.slice(-1);
            e.preventDefault();
            cliActions.current?.restore(pending.shown + e.key);
            return;
          } else if (e.key !== 'Shift') placeInstantKeyRef.current = null;
        }
        // Typing any alphanumeric or @ / ( / - symbol focuses the AutoCAD Command Line seamlessly!
        // Dock tabs, like Ribbon buttons, keep Enter/Space but allow typing a CAD command.
        // Panel buttons too: a keyboard user on a symbol tile or a layer button types the position or the next command.
        const onCommandButton = (target?.tagName === 'BUTTON' &&
          (target.hasAttribute('data-dock-tab') || target.closest('.cad-header, .cad-ribbon'))) || isPanelButton(target);
        if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1 && !inCli && (!onInteractiveControl || (onCommandButton && e.key !== ' '))) {
          cliInputRef.current?.focus();
        }
      }
    };

    // Chromium shares native undo history across inputs. Once a field's undo
    // stack runs out, beforeinput targets a different field *before* moving
    // focus there. Keep undo/redo in the editor the user is still typing in.
    const keepTextHistoryLocal = (event: InputEvent) => {
      if (event.inputType !== 'historyUndo' && event.inputType !== 'historyRedo') return;
      const focused = document.activeElement;
      if ((focused instanceof HTMLInputElement || focused instanceof HTMLTextAreaElement) &&
        event.target !== focused && !focused.contains(event.target as Node)) event.preventDefault();
    };
    // Mark docked-panel fields the user has typed in since focusing them (see the Escape rule above).
    const onPanelInput = (ev: Event) => {
      const el = ev.target as HTMLElement | null;
      if (el?.closest?.('.modal-docked, [data-style-tab="dim"]')) el.dataset.d2dTyped = '1';
    };
    const onPanelFocus = (ev: Event) => {
      const el = ev.target as HTMLElement | null;
      if (el?.dataset && el.dataset.d2dTyped) delete el.dataset.d2dTyped;
    };
    document.addEventListener('beforeinput', keepTextHistoryLocal, true);
    document.addEventListener('input', onPanelInput, true);
    document.addEventListener('focusin', onPanelFocus, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('beforeinput', keepTextHistoryLocal, true);
      document.removeEventListener('input', onPanelInput, true);
      document.removeEventListener('focusin', onPanelFocus, true);
    };
  }, [
    windowClosePrompt,
    closeConfirmState,
    confirmRequest,
    downloadQuestion,
    commaQuestion,
    dialog,
    doc,
    selectedIds,
    openModal,
    updateSettings,
    runCommandByName,
    appendLogs,
    handleUndo,
    handleRedo,
    modalUndo,
    dockUndo,
    handleNewBlankDrawing,
    handleSaveProject,
    handleOpenSaveAs,
    handleSaveAll,
    setSelectedIds,
    handleCopyClip,
    handleCutClip,
    handlePasteClip,
    beginExternalPaste,
    clipboard,
    handleCancel,
    handleEscapeKey,
    handleEraseSelected,
    handleCliSubmit,
    writeLogs,
    applyActionResult,
    effectiveAliases,
    togglePropsPanel,
    focusSidePanel,
    panelAutoHide.props,
    isNarrowViewport,
    closeLayersPanel,
    closePropsPanelByUser,
    safeIdx,
    activeCommand,
    publishOutcome,
  ]);

  // Tab management
  const addNewTab = (newDoc: CadDocument, sourceFileName?: string, quietLog = false): string => {
    const cw = canvasRef.current?.clientWidth || 900;
    const ch = canvasRef.current?.clientHeight || 600;
    const fittedDoc =
      newDoc.entities.length > 0
        ? { ...newDoc, camera: fitCameraForDoc(newDoc, cw, ch) }
        : newDoc;
    const resolvedFileName = sourceFileName ?? formatDrawingFileName(fittedDoc.name, defaultDrawingFormat);
    const createdTab = { ...makeFreshTab(fittedDoc, resolvedFileName), example: true };
    setTabs((prev) => {
      const next = [...prev, createdTab];
      setActiveTabIdx(next.length - 1);
      return next;
    });
    clearAllCommands();
    if (!quietLog) appendLogs([`Opened drawing "${resolvedFileName}".`]);
    return createdTab.tabId;
  };

  const handleNewFromTemplate = (id: DrawingTemplateId) => {
    const tpl = getDrawingTemplate(id);
    if (isSampleTemplateId(id)) {
      recordUsageFileOpen('sample', { isSample: true });
      const sampleDoc = createTemplateDocument(id);
      const createdTabId = addNewTab(sampleDoc, undefined, true);
      const notice = formatTemplateSetupNotice(tpl.label, sampleDoc, uiLang);
      publishOutcome({ cmd: 'NEW', summary: notice, tone: 'info', tabId: createdTabId }, sampleDoc);
      appendLogs([notice]);
      return;
    }
    const name = untitledTabName(tabsRef.current, uiLang);
    const tplDoc = createTemplateDocument(id, name);
    const fileName = formatDrawingFileName(tplDoc.name, defaultDrawingFormat);
    const newTab = { ...makeNewDrawingTab(tplDoc, fileName), fromTemplate: tpl.label };
    const nextTabs = [...tabsRef.current, newTab];
    tabsRef.current = nextTabs;
    setTabs(nextTabs);
    setActiveTabIdx(nextTabs.length - 1);
    clearAllCommands();
    const notice = formatTemplateSetupNotice(tpl.label, tplDoc, uiLang);
    publishOutcome({ cmd: 'NEW', summary: notice, tone: 'info', tabId: newTab.tabId }, tplDoc);
    appendLogs([notice]);
  };

  /** nybegynder-emne-01: after Save settings in Welcome, ask in the result bar whether to start a drawing with the choice now. */
  const offerNewFromStartupChoice = (prefs: StartupPreferences) => {
    const choice = prefs.drawing;
    const templateId: DrawingTemplateId | null = isDrawingTemplateId(choice) ? choice : choice === 'sample' ? 'floorplan' : null;
    const lang = prefs.language;
    const name = templateId ? trUi(getDrawingTemplate(templateId).label, lang) : `${trUi('Blank drawing', lang)} (${prefs.units})`;
    publishOutcome({
      cmd: 'NEW',
      summary: trFmt('Saved. New drawings start with “{v0}”. Make a new drawing with it now?', { v0: name }, lang),
      tone: 'info',
      persistent: true,
      extraAction: {
        label: trUi('New drawing now', lang),
        labelForLang: (l) => trUi('New drawing now', l),
        tone: 'primary',
        testId: 'outcome-new-from-startup-btn',
        onClick: () => {
          setCommandOutcome(null);
          if (templateId) handleNewFromTemplate(templateId);
          else handleNewBlankDrawing(prefs.units);
        },
      },
    });
  };

  const executeCloseTab = (idx: number) => {
    const targetTab = tabsRef.current[idx];
    clearAllCommands();
    if (targetTab) {
      writeAutosaveIfNewer(targetTab.tabId);
      tabSnapshotsRef.current.delete(targetTab.tabId);
      savedRevisionsRef.current.delete(targetTab.tabId);
      prevSelectionByTabRef.current.delete(targetTab.tabId);
    }
    if (tabsRef.current.length <= 1) {
      const freshDoc = createBlankDocument(untitledDrawingBase(uiLang) + '1', defaults.units);
      setTabs([makeNewDrawingTab(freshDoc, formatDrawingFileName(freshDoc.name, defaultDrawingFormat))]);
      setActiveTabIdx(0);
      return;
    }
    setTabs((prev) => prev.filter((_, i) => i !== idx));
    setActiveTabIdx((prev) => Math.max(0, prev >= idx ? prev - 1 : prev));
  };

  const closeTab = (idx: number) => {
    const targetTab = tabs[idx];
    const hasUnsaved = Boolean(targetTab?.dirty || targetTab?.beditSession?.dirty);
    if (hasUnsaved) {
      // The name exactly as the tab shows it, with its extension (and number when two tabs share a name).
      const tabName = tabLabels[idx] ?? targetTab?.sourceFileName ?? formatDrawingFileName(targetTab?.doc.name ?? '', defaultDrawingFormat);
      const label = targetTab?.beditSession
        ? trFmt('block "{block}" in "{drawing}"', { block: targetTab.beditSession.blockName, drawing: tabName }, uiLang, 'tekstfejl')
        : `"${tabName}"`;
      setConfirmRequest({
        title: trBi("Close drawing with unsaved changes?", "Luk tegning med ugemte ændringer?", uiLang),
        message:
          trFmt("Close {v0} with unsaved changes?", { v0: label }, uiLang),
        confirmLabel: trBi("Discard & Close", "Kassér & luk", uiLang),
        confirmTone: 'danger',
        secondaryLabel: !targetTab?.beditSession
          ? trBi("Save & Close", "Gem & luk", uiLang)
          : undefined,
        cancelLabel: trBi("Cancel", "Annullér", uiLang),
        onSecondary: !targetTab?.beditSession
          ? () => {
              void handleSaveProject(undefined, false, undefined, targetTab, true, true).then((saved) => {
                const latest = tabsRef.current;
                if (saved && canCloseSavedTabs(latest, [targetTab])) executeCloseTab(latest.findIndex(t => t.tabId === targetTab.tabId));
                else appendLogs(['CLOSE cancelled (drawing was not saved).']);
              });
            }
          : undefined,
        // By id: a tab opened or closed while the question was open must not move "Discard" to another drawing.
        onConfirm: () => {
          const at = tabsRef.current.findIndex(t => t.tabId === targetTab?.tabId);
          if (at >= 0) executeCloseTab(at);
        },
        onCancel: () => appendLogs(['CLOSE cancelled.']),
      });
      return;
    }
    executeCloseTab(idx);
  };
  closeTabRef.current = closeTab;

  const cleanupClosedTabs = (closedTabs: ReadonlyArray<DocTabState>) => {
    for (const closed of closedTabs) {
      tabSnapshotsRef.current.delete(closed.tabId);
      savedRevisionsRef.current.delete(closed.tabId);
      prevSelectionByTabRef.current.delete(closed.tabId);
    }
  };

  const executeCloseAllTabs = () => {
    const prevTabs = tabsRef.current;
    clearAllCommands();
    cleanupClosedTabs(prevTabs);
    void deleteRecoveryCopy(instanceIdRef.current);
    const freshDoc = createBlankDocument(untitledDrawingBase(uiLang) + '1', defaults.units);
    const freshTab = makeNewDrawingTab(freshDoc, formatDrawingFileName(freshDoc.name, defaultDrawingFormat));
    setTabs([freshTab]);
    setActiveTabIdx(0);
    setCloseConfirmState(null);
    appendLogs([`CLOSEALL: Closed ${prevTabs.length} drawing ${prevTabs.length === 1 ? 'tab' : 'tabs'}.`]);
  };

  const executeCloseOtherTabs = (keepIdx: number) => {
    const prevTabs = tabsRef.current;
    const clampedKeep = Math.max(0, Math.min(keepIdx, prevTabs.length - 1));
    const keptTab = prevTabs[clampedKeep];
    if (!keptTab || prevTabs.length <= 1) {
      setCloseConfirmState(null);
      return;
    }
    const closedTabs = prevTabs.filter((_, i) => i !== clampedKeep);
    clearAllCommands();
    cleanupClosedTabs(closedTabs);
    setTabs([keptTab]);
    setActiveTabIdx(0);
    reconcileInstanceAutosaveForTabs([keptTab]);
    setCloseConfirmState(null);
    appendLogs([`CLOSEOTHERS: Closed ${closedTabs.length} other ${closedTabs.length === 1 ? 'tab' : 'tabs'}, kept "${keptTab.doc.name}".`]);
  };

  const tabsChangedNotice = () => trBi("Tabs changed while this question was open. Nothing was closed.",
    "Fanerne blev ændret, mens spørgsmålet var åbent. Intet er lukket.", uiLang);

  const requestCloseAllTabs = () => {
    const unsaved = fileTabSummaries.filter((t) => t.dirty);
    if (unsaved.length > 0) {
      setCloseConfirmState({
        mode: 'all',
        unsavedTabs: unsaved,
        totalToClose: tabsRef.current.length,
      });
      return;
    }
    executeCloseAllTabs();
  };

  const requestCloseOtherTabs = (keepIdx = safeIdx) => {
    const prevTabs = tabsRef.current;
    if (prevTabs.length <= 1) {
      appendLogs(['CLOSEOTHERS: Only one tab is open.']);
      return;
    }
    const clampedKeep = keepIdx >= 0 && keepIdx < prevTabs.length ? keepIdx : safeIdx;
    const unsaved = fileTabSummaries.filter((t) => t.index !== clampedKeep && t.dirty);
    if (unsaved.length > 0) {
      setCloseConfirmState({
        mode: 'others',
        keepTabId: prevTabs[clampedKeep].tabId,
        unsavedTabs: unsaved,
        totalToClose: prevTabs.length - 1,
      });
      return;
    }
    executeCloseOtherTabs(clampedKeep);
  };

  const handleCloseSavedTabs = () => {
    const prevTabs = tabsRef.current;
    if (prevTabs.length <= 1) {
      appendLogs(['Close Saved Tabs: Only one tab is open.']);
      return;
    }
    const keptTabs = prevTabs.filter((t) => Boolean(t.dirty || t.beditSession?.dirty));
    const closedTabs = prevTabs.filter((t) => !t.dirty && !t.beditSession?.dirty);
    if (closedTabs.length === 0) {
      appendLogs(['Close Saved Tabs: All open tabs have unsaved changes.']);
      return;
    }
    clearAllCommands();
    cleanupClosedTabs(closedTabs);
    if (keptTabs.length === 0) {
      void deleteRecoveryCopy(instanceIdRef.current);
      const freshDoc = createBlankDocument(untitledDrawingBase(uiLang) + '1', defaults.units);
      setTabs([makeNewDrawingTab(freshDoc, formatDrawingFileName(freshDoc.name, defaultDrawingFormat))]);
      setActiveTabIdx(0);
    } else {
      const activeId = prevTabs[safeIdx]?.tabId;
      const nextActiveIdx = Math.max(
        0,
        keptTabs.findIndex((t) => t.tabId === activeId),
      );
      setTabs(keptTabs);
      setActiveTabIdx(nextActiveIdx);
      reconcileInstanceAutosaveForTabs(keptTabs);
    }
    appendLogs([`Closed ${closedTabs.length} saved ${closedTabs.length === 1 ? 'tab' : 'tabs'}.`]);
  };

  agentTabOpsRef.current = { closeTab: executeCloseTab, reconcileAutosave: reconcileInstanceAutosaveForTabs };
  closeTabActionsRef.current = {
    closeActive: () => closeTab(safeIdx),
    closeOthers: () => requestCloseOtherTabs(safeIdx),
    closeAll: requestCloseAllTabs,
  };

  const activeSaveFormat = resolveDrawingFileFormat(currentTab.sourceFileName, defaultDrawingFormat);

  const activeTrace = doc.activeTraceId ? doc.traces?.find((t) => t.id === doc.activeTraceId) ?? null : null;
  const canUndo =
    !!panelUndo || activeCommand?.name === 'UX_PICK' ||
    (currentTab.beditSession ? currentTab.beditSession.undoStack.length > 0 : currentTab.undoStack.length > 0) ||
    Boolean(activeCommand && hasInCommandUndoWork(activeCommand));
  // fortryd-graense: the disabled Undo button says why there is nothing left when old steps were dropped.
  const undoTrimmedKept = undoTrimmedTabsRef.current.get(currentTab.beditSession ? `${currentTab.tabId}:bedit` : currentTab.tabId);
  const undoExhaustedHint = !canUndo && undoTrimmedKept ? commandHistoryLine(undoExhaustedLine(undoTrimmedKept), uiLang) : undefined;
  const canRedo = panelUndo
    ? panelUndo.canRedoDraft(redoStack) || panelUndo.canRedoDocument(redoStack)
    : redoStack.length > 0;

  // Post-commit test probe registration & revision bumps (100% dead-code-eliminated in production builds!)
  useLayoutEffect(() => {
    if (!TEST_HOOKS_ENABLED) return;
    bumpTestDocRevision();
  }, [currentTab.tabId, currentTab.editRevision, doc.activeSpace, doc.currentLayer, doc.entities.length]);

  useLayoutEffect(() => {
    if (!TEST_HOOKS_ENABLED) return;
    bumpTestCmdRevision();
  }, [activeCommand?.name, activeCommand?.step, activeCommand?.prompt, dialog]);

  useLayoutEffect(() => {
    if (!TEST_HOOKS_ENABLED) return;
    registerTestHookProviders({
      getStateSummary: () => {
        const entityCountsByType: Record<string, number> = {};
        const entityCountsByLayer: Record<string, number> = {};
        for (const ent of doc.entities) {
          entityCountsByType[ent.type] = (entityCountsByType[ent.type] ?? 0) + 1;
          entityCountsByLayer[ent.layer] = (entityCountsByLayer[ent.layer] ?? 0) + 1;
        }
        return {
          activeTabId: currentTab.tabId,
          activeTabName: doc.name,
          tabCount: tabs.length,
          activeSpace: doc.activeSpace,
          activeLayer: doc.currentLayer,
          entityCount: doc.entities.length,
          entityCountsByType,
          entityCountsByLayer,
          selectionIds: Array.from(selectedIds),
          activeCommand: activeCommand
            ? { name: activeCommand.name, step: activeCommand.step, prompt: activeCommand.prompt, mode: activeCommand.mode }
            : null,
          openModal: dialog ?? (windowClosePrompt ? 'windowCloseConfirm' : closeConfirmState ? 'closeConfirm' : confirmRequest ? 'confirm' : null),
          openToolPanel: toolPanel?.id ?? null,
          dirty: currentTab.dirty,
          undoDepth: currentTab.beditSession
            ? currentTab.beditSession.undoStack.length
            : currentTab.undoStack.length,
          redoDepth: currentTab.beditSession
            ? currentTab.beditSession.redoStack.length
            : currentTab.redoStack.length,
          camera: { ...doc.camera },
          lastLogs: logs.slice(-10),
          uxMarkers: (uxOverlay?.markers ?? []).map((m) => ({ kind: m.kind, ...(m.label ? { label: m.label } : {}) })),
        };
      },
      getEntityGeometry: (id: string) => doc.entities.find((e) => e.id === id) ?? null,
      findNonFiniteGeometry: () => {
        const bad: Array<{ scope: string; id?: string; path: string; value: string }> = [];
        const walk = (val: unknown, scope: string, id: string | undefined, path: string, depth: number) => {
          if (bad.length >= 64 || depth > 8 || val === null || val === undefined) return;
          if (typeof val === 'number') {
            if (!Number.isFinite(val)) {
              bad.push({ scope, id, path, value: String(val) });
            }
            return;
          }
          if (Array.isArray(val)) {
            for (let i = 0; i < val.length && bad.length < 64; i++) {
              walk(val[i], scope, id, `${path}[${i}]`, depth + 1);
            }
            return;
          }
          if (typeof val === 'object') {
            for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
              if (bad.length >= 64) break;
              walk(v, scope, id, path ? `${path}.${k}` : k, depth + 1);
            }
          }
        };
        for (const e of doc.entities) walk(e, 'model', e.id, e.type, 0);
        for (const l of doc.layouts ?? []) {
          for (const pe of l.paperEntities ?? []) walk(pe, `layout:${l.name}`, pe.id, pe.type, 0);
        }
        for (const [bName, blk] of Object.entries(doc.blocks ?? {})) {
          for (const be of blk?.entities ?? []) walk(be, `block:${bName}`, be.id, be.type, 0);
        }
        return bad;
      },
      serializeActiveProject: () => serializeProject(exportableDoc, false),
      requestDesktopNudge: () => setDesktopNudgeVisible(true),
      appendPassiveLogs: (lines: string[]) => appendPassiveLogs(lines),
    });
  });

  /** Generate Array: one undo step, and afterwards nothing is selected; the sources stay the Previous (P) set. */
  const commitArrayCreation = useCallback(
    (spec: ArrayCreateSpec) => {
      const made = buildArrayCreationWithLinks(doc, selectedIds, spec);
      if ('error' in made) {
        appendLogs([made.error]);
        return;
      }
      commitDocChange(made.docPatch, true, {
        undoLabel: made.undoLabel,
        onOutcome: (applied, rejected) => {
          if (applied && !rejected) setSelectedIds(made.selection);
        },
      });
      appendLogs(made.logs);
    },
    [doc, selectedIds, commitDocChange, appendLogs, setSelectedIds],
  );

  const [skipOutlines, setSkipOutlines] = useState(false);
  useEffect(() => { setSkipOutlines(false); }, [dialog]);
  const offerOutlines = useMemo(() => {
    if (skipOutlines || !['camStudio', 'nesting', 'laserClean', 'aiToLaser'].includes(dialog ?? '')) return false;
    let filled = false;
    for (const e of doc.entities) {
      if (e.visible === false || (selectedIds.size && !selectedIds.has(e.id))) continue;
      if (isOutlineFill(e)) filled = true;
      if (['line', 'circle', 'arc', 'polyline', 'ellipse', 'spline', 'insert'].includes(e.type)) return false;
    }
    return filled;
  }, [dialog, doc, selectedIds, skipOutlines]);

  return (
    <UiLanguageProvider lang={uiLang} onChangeLanguage={handleSelectLanguage}>
    <SheetViewContext.Provider value={sheetView}>
    <div
      className="cad-app"
      data-theme={theme}
      onDragEnter={(e) => {
        if (getAppUpdateState().status === 'installing') {
          e.preventDefault();
          return;
        }
        if (dialog === 'nesting' || dialog === 'splitParts' || dialog === 'laserClean' || dialog === 'aiToLaser' || dialog === 'engrave' || dialog === 'feedback' || !hasFileDragPayload(e.dataTransfer)) return;
        e.preventDefault();
        fileDragDepthRef.current += 1;
        setIsFileDragActive(true);
      }}
      onDragOver={(e) => {
        if (getAppUpdateState().status === 'installing') {
          e.preventDefault();
          return;
        }
        if (dialog === 'nesting' || dialog === 'splitParts' || dialog === 'laserClean' || dialog === 'aiToLaser' || dialog === 'engrave' || dialog === 'feedback' || !hasFileDragPayload(e.dataTransfer)) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      }}
      onDragLeave={(e) => {
        if (dialog === 'nesting' || dialog === 'splitParts' || dialog === 'laserClean' || dialog === 'aiToLaser' || dialog === 'engrave' || dialog === 'feedback' || !hasFileDragPayload(e.dataTransfer)) return;
        fileDragDepthRef.current = Math.max(0, fileDragDepthRef.current - 1);
        if (fileDragDepthRef.current === 0) setIsFileDragActive(false);
      }}
      onDrop={(e) => {
        if (getAppUpdateState().status === 'installing') {
          e.preventDefault();
          fileDragDepthRef.current = 0;
          setIsFileDragActive(false);
          return;
        }
        if (dialog === 'nesting' || dialog === 'splitParts' || dialog === 'laserClean' || dialog === 'aiToLaser' || dialog === 'engrave' || dialog === 'feedback') return;
        e.preventDefault();
        fileDragDepthRef.current = 0;
        setIsFileDragActive(false);
        const origins = new Map<File, SaveOrigin>();
        const { files, skippedDirectories } = extractDroppedFiles(e.dataTransfer, (file, item) => {
          const origin = fileSaveOrigin(file, item);
          if (origin) origins.set(file, origin);
        });
        if (skippedDirectories.length > 0) {
          appendLogs([
            `Skipped dropped folder(s): ${skippedDirectories.join(', ')} — drop individual .DWG, .DXF, .F2D, .DWT, .PDF, .SVG, or image files.`,
          ]);
        }
        if (files.length > 0) {
          startNewOpenRef.current();
          void openFilesTogether(files, filePathOf, (f) => f, async (file, pictures) => {
            markDirectFile();
            await loadImportedFile(file, origins.get(file), false, pictures);
          }, sameDroppedFile);
        }
      }}
    >
      {dxfDialog}
      {svgDialog}
      {pdfDialog}
      {fillDialog}
      {offerOutlines && <OutlineOffer
        close={() => setDialog(null)}
        skip={() => setSkipOutlines(true)}
        add={() => {
          const edges = missingOutlines(doc, selectedIds);
          if (!edges.length) { setSkipOutlines(true); return; }
          commitDocChange(d => ({ ...d, entities: d.entities.concat(edges) }), true, {
            onOutcome: applied => {
              if (applied) {
                setSelectedIds(new Set(edges.map(e => e.id)));
                setSkipOutlines(true);
              }
            },
          });
        }}
      />}
      {welcome && showingWelcome && (
        <QuickSetup usageCounterEnabled={usageCounterEnabled} onDisableUsage={() => handleUpdateUsageCounterEnabled(false)}
          value={welcome.draft} manual={welcome.manual} languageChoice={welcomeLanguage} onChange={draft => {
            // A language from the list is shown once it is loaded, like Settings (handleSelectLanguage).
            const language = draft.language;
            if (language === welcome.draft.language || isAppLanguageLoaded(language)) {
              dropWelcomeLanguage();
              if (language !== welcome.draft.language) welcomeLoadedLangRef.current = language;
              return setWelcome({...welcome, draft});
            }
            setWelcome({...welcome, draft: {...draft, language: welcome.draft.language}});
            if (welcomeLanguageRef.current?.language === language) return;
            welcomeLanguageRef.current = { language, keep: false };
            setWelcomeLanguage(language);
            void loadAppLanguage(language).then((loaded) => {
              const pending = welcomeLanguageRef.current;
              if (pending?.language !== language) return; // another language or Cancel came first
              welcomeLanguageRef.current = null;
              setWelcomeLanguage(null);
              if (!loaded) return setFileNotice(languageUnavailableNotice(language, uiLang));
              rememberLanguageForOffline(language);
              if (!pending.keep) {
                welcomeLoadedLangRef.current = language;
                return setWelcome((w) => w && {...w, draft: {...w.draft, language}});
              }
              welcomeLoadedLangRef.current = null;
              const saved = { ...defaultsRef.current, language, configured: true };
              saveStartupPreferences(saved);
              setDefaults(saved);
            });
          }}
          recovery={recoveryInWelcome ? recoveryPanel() : undefined}
          // Welcome back only when there is something to continue; otherwise Quick setup returns as before.
          returning={returningStart && (recentDrawingsOnly.length > 0 || recentTemplates.length > 0)}
          onShowSetup={() => setWelcome({ draft: defaults, manual: true })}
          recent={recentDrawingsOnly.length ? (
            <RecentDrawingsList place="welcome" entries={recentDrawingsOnly} lang={uiLang} max={5}
              onOpen={(entry) => void openRecent(entry)}
              onRemove={(entry) => void removeRecentDrawing(entry.id)}
              onClear={() => void clearRecentDrawings()} />
          ) : undefined}
          myTemplates={!welcome.manual && recentTemplates.length ? (
            <div className="quick-template-group" data-testid="welcome-my-templates">
              <div className="quick-template-group-label">{trUi('My Templates', uiLang)}</div>
              <div className="quick-template-chips">
                {recentTemplates.map((entry) => (
                  <button key={entry.id} type="button" className="quick-template-chip" data-testid="welcome-my-template"
                    title={entry.name} onClick={() => void openRecent(entry)}>
                    <span className="quick-template-chip-label">{entry.name}</span>
                    <span className="quick-template-chip-desc">{recentTimeText(entry.at, uiLang)}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : undefined}
          onSkip={() => {
            progress('setup_skip');
            laterRecovery();
            keepWelcomeLanguage();
            const lang = welcomeLoadedLangRef.current ?? welcome.draft.language;
            welcomeLoadedLangRef.current = null;
            saveDefaults({ ...defaults, language: lang });
          }}
          onDismiss={() => {
            laterRecovery();
            if (welcome.manual) {
              dropWelcomeLanguage();
              welcomeLoadedLangRef.current = null;
              return setWelcome(null);
            }
            keepWelcomeLanguage();
            // Escape and continuing into the drawing keep only the language, just like Skip.
            // Statistics choices are applied by their own controls, never by closing the dialog.
            const lang = welcomeLoadedLangRef.current ?? welcome.draft.language;
            welcomeLoadedLangRef.current = null;
            if (lang !== defaults.language) {
              return saveDefaults({ ...defaults, language: lang });
            }
            if (defaults.configured) setWelcome(null);
            else saveDefaults(defaults);
          }}
          onAccept={(acceptedDraft) => {
            const lang = welcomeLoadedLangRef.current ?? acceptedDraft?.language ?? welcome.draft.language;
            const draft = { ...(acceptedDraft ?? welcome.draft), language: lang };
            const manual = welcome.manual;
            welcomeLoadedLangRef.current = null;
            laterRecovery();
            keepWelcomeLanguage();
            progress('setup_done');
            progress(isStartupSampleDrawing(draft.drawing) ? 'sample' : 'blank');
            confirmWelcome(draft);
            if (manual || currentTab.editRevision || currentTab.beditSession || (currentTab.sourceFileName && !currentTab.newDrawing) ||
                currentTab.openedSourceFile || currentTab.undoStack.length) {
              // nybegynder-emne-01: Save settings (or Start drawing over work already open) only stored the choice, so
              // nothing visible happened. The result bar now asks whether to make a new drawing with it at once, in a
              // new tab: the drawing that is open, saved or not, is never replaced.
              if (draft.drawing !== defaults.drawing) offerNewFromStartupChoice(draft);
              return;
            }
            const chosenTpl = isDrawingTemplateId(draft.drawing)
              ? getDrawingTemplate(draft.drawing)
              : draft.drawing === 'sample'
                ? getDrawingTemplate('floorplan')
                : null;
            if (
              draft.drawing !== defaults.drawing ||
              draft.units !== defaults.units ||
              draft.language !== defaults.language ||
              (isStartupBlankDrawing(draft.drawing) && currentTab.example)
            ) {
              const newTab = makeStartupTab(draft, defaultDrawingFormat);
              setTabs([newTab]);
              if (chosenTpl) {
                const notice = formatTemplateSetupNotice(chosenTpl.label, newTab.doc, draft.language);
                publishOutcome({ cmd: 'NEW', summary: notice, tone: 'info', tabId: newTab.tabId }, newTab.doc);
                appendLogs([notice]);
              }
            } else if (chosenTpl) {
              const notice = formatTemplateSetupNotice(chosenTpl.label, currentTab.doc, draft.language);
              publishOutcome({ cmd: 'NEW', summary: notice, tone: 'info', tabId: currentTab.tabId }, currentTab.doc);
              appendLogs([notice]);
            }
          }}/>
      )}
      {recoveryCardShown && (
        <RecoveryCard rows={recoveryRowsList} lang={uiLang} busy={recoveryBusy} status={recoveryStatus}
          autoFocus={recoveryView === 'open'}
          onRestoreAll={() => void restoreRecoveryRows(recoveryRowsList)}
          onRestore={(row) => void restoreRecoveryRows([row as RecoveryRow<AnyRecoverableAutosave>])}
          onDiscard={(row) => void discardRecoveryRow(row as RecoveryRow<AnyRecoverableAutosave>)}
          onLater={laterRecovery} />
      )}
      {isFileDragActive && (
        <div className="cad-drop-overlay" aria-live="polite">
          <div className="cad-drop-overlay-card">
            <div className="cad-drop-overlay-title">{trUi("Drop drawing file to open in Desk2D", uiLang)}</div>
            <div className="cad-drop-overlay-sub">{trUi(".DWG · .DXF · .F2D · .DWT · .PDF · .AI · .SVG · Images", uiLang)}</div>
          </div>
        </div>
      )}
      <input
        ref={fileInputRef}
        data-testid="file-open-input"
        type="file"
        multiple
        accept=".dwg,.dxf,.pdf,.ai,.svg,.dwt,.f2dt,.f2d,.json,.zip,.png,.jpg,.jpeg,.webp,.gif,.bmp"
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length > 0) {
            startNewOpenRef.current();
            void openFilesTogether(files, filePathOf, (f) => f, (f, pictures) => loadImportedFile(f, undefined, false, pictures), sameDroppedFile);
          }
          e.target.value = '';
        }}
      />
      <input
        ref={templateInputRef}
        data-testid="template-open-input"
        type="file"
        accept=".dwt,.f2dt"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            startNewOpenRef.current();
            void loadImportedFile(f);
          }
          e.target.value = '';
        }}
      />
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          for (const f of Array.from(e.target.files ?? [])) handleAttachImageFile(f);
          e.target.value = '';
        }}
      />
      <input
        ref={pdfImportInputRef}
        data-testid="pdf-import-input"
        type="file"
        accept=".pdf,application/pdf"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void runCapturedImport(f, handleImportPdfFile);
          e.target.value = '';
        }}
      />
      <input
        ref={aiImportInputRef}
        data-testid="ai-import-input"
        type="file"
        accept=".ai,application/postscript,application/illustrator,application/pdf"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void runCapturedImport(f, handleImportAiFile);
          e.target.value = '';
        }}
      />
      <input
        ref={pdfAttachInputRef}
        type="file"
        accept=".pdf,application/pdf"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleAttachPdfUnderlay(f);
          e.target.value = '';
        }}
      />
      <input
        ref={svgImportInputRef}
        type="file"
        accept=".svg,image/svg+xml"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void handleSvgImportFile(f);
          e.target.value = '';
        }}
      />
      <input
        ref={redlinesInputRef}
        type="file"
        accept=".json,application/json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) {
            void f.text().then((jsonText) => {
              const target = tabsRef.current.find((tab) => tab.tabId === currentTab.tabId);
              if (!target || target.beditSession) {
                appendLogs(['IMPORTREDLINES: Open the drawing outside Block Editor, then try again.']);
                return;
              }
              const drawing = target.doc;
              const preview = importRedlinesToTrace(drawing, jsonText, f.name.replace(/\.json$/i, ''));
              const trace = preview.trace;
              if (!trace) {
                appendLogs([`IMPORTREDLINES: Could not import "${f.name}": ${preview.error ?? 'unknown problem'}`]);
                return;
              }
              const commitRedlines = () => {
                commitDocChange(
                  (d) =>
                    d.id === drawing.id && d.name === drawing.name
                      ? { ...d, traces: [...(d.traces ?? []), trace] }
                      : d,
                  true,
                  {
                    undoLabel: `Import redlines (${trace.name})`,
                    onOutcome: (applied) => {
                      if (!applied) {
                        appendLogs(['IMPORTREDLINES: The drawing changed before import. Open the intended drawing and try again.']);
                        return;
                      }
                      const count = preview.importedCount;
                      const skipped = preview.skipped ?? 0;
                      appendLogs([
                        `IMPORTREDLINES: Imported ${count} ${count === 1 ? 'comment' : 'comments'} from ${trace.author} into "${trace.name}". Find it in View › Review Trace.`,
                        ...(skipped ? [`IMPORTREDLINES: Skipped ${skipped} empty or damaged ${skipped === 1 ? 'comment' : 'comments'}.`] : []),
                      ]);
                    },
                  },
                );
              };
              if (preview.drawingMismatch) {
                const from = preview.sourceDrawingName ? `"${preview.sourceDrawingName}"` : 'another drawing';
                const detail = preview.sameIdOtherName
                  ? `This markup file was made for ${from} — a version of this drawing with another name (for example before a Save As). The drawing may have changed since, so check that the comments land in the right places.`
                  : preview.sameNameOtherId
                    ? `This markup file was made for a drawing called "${drawing.name}", but maybe another copy or an older version of it. Check that the comments land in the right places.`
                    : `This markup file was made for ${from}, not for "${drawing.name}". The comments may land in the wrong places.`;
                setConfirmRequest({
                  title: trBi("Import markup from another drawing?", "Importér bemærkninger fra anden tegning?", uiLang),
                  message: trFmt("Markup file \"{v0}\" belongs to {v1}.", { v0: f.name, v1: from }, uiLang),
                  detail,
                  confirmLabel: trBi("Import Anyway", "Importér alligevel", uiLang),
                  confirmTone: 'primary',
                  cancelLabel: trBi("Cancel", "Annullér", uiLang),
                  onConfirm: commitRedlines,
                  onCancel: () => appendLogs([`IMPORTREDLINES: Not imported — "${f.name}" belongs to ${from}.`]),
                });
                return;
              }
              commitRedlines();
            }).catch(() => {
              appendLogs([`IMPORTREDLINES: Could not read "${f.name}". Choose the .json file saved from the review page.`]);
            });
          }
          e.target.value = '';
        }}
      />
      <input
        ref={xrefInputRef}
        type="file"
        accept=".dwg,.dxf,.f2d,.json"
        style={{ display: 'none' }}
        onChange={(e) => {
          const all = reloadXrefTargetIdRef.current === RELOAD_ALL_XREFS;
          e.target.multiple = false;
          if (all) {
            reloadXrefTargetIdRef.current = null;
            const files = [...(e.target.files ?? [])];
            if (files.length) void handleReloadAllXrefFiles(files);
            e.target.value = '';
            return;
          }
          const f = e.target.files?.[0];
          if (f) void handleAttachOrReloadXrefFile(f);
          e.target.value = '';
        }}
      />

      {showHistory && <DrawingVersions da={uiLang === 'da'} close={() => setShowHistory(false)}
        autosave={hasAutosave ? () => { setShowHistory(false); handleRestoreAutosave(); } : undefined}
        open={async id => {
          setShowHistory(false);
          const invoke = getTauriInvoke()!;
          try {
            const item = await invoke('read_drawing_version', {id}) as {name: string; size: number; token?: number};
            if (item.token === undefined) throw new Error();
            const name = item.name.replace(/(\.[^.]+)$/, (trBi(" - restored", " - gendannet", uiLang)) + '$1');
            const source: DesktopDxf = {name, size: item.size, token: item.token, invoke};
            try {
              const file = /\.dxf$/i.test(name) ? source : new File([
                await readDxfFile(source, new AbortController().signal, () => {})
              ], name);
              startNewOpenRef.current();
              await loadImportedFile(file, {protectExisting: true});
            } finally {
              await invoke('close_pending_dxf', {token: item.token}).catch(() => {});
            }
          } catch {
            setFileNotice(trBi("Unable to open this copy. Choose another version.", "Kopien kunne ikke åbnes. Vælg en anden version.", uiLang));
          }
        }} />}
      <Ribbon
        onToolButton={handleRibbonToolButton}
        welcomeConfirmed={defaults.welcomeConfirmed}
        onOpenWelcome={() => {
          const firstField = document.querySelector<HTMLSelectElement>('#quick-setup select');
          if (firstField) firstField.focus();
          else setWelcome({draft: defaults, manual: true});
        }}
        doc={doc}
        activeCommand={activeCommand?.name ?? null}
        lispCommands={currentTab.lispCommands}
        customAliases={effectiveAliases}
        canUndo={canUndo}
        undoExhaustedHint={undoExhaustedHint}
        canRedo={canRedo}
        theme={theme}
        uiLang={uiLang}
        defaultDrawingFormat={defaultDrawingFormat}
        activeSaveFormat={activeSaveFormat}
        showPropsPanel={showPropsPanel}
        showLayersPanel={showLayersPanel}
        showAiPanel={aiEnabled && showAiPanel}
        aiEnabled={aiEnabled}
        onOpenAgentConnect={ENABLE_MCP && aiEnabled ? () => runCommandByName('AICONNECT') : undefined}
        showPreviewFeatures={showPreviewFeatures}
        hiddenRibbonTabs={hiddenRibbonTabs}
        onUpdateHiddenRibbonTabs={handleUpdateHiddenRibbonTabs}
        academyMode={academyActive}
        onToggleAcademy={() => toggleAcademyModeRef.current()}
        quickBandShown={quickBandShown}
        quickMeasureActive={activeCommand?.name === 'MEASUREGEOM'}
        quickCalcOpen={toolPanel?.id === 'calc'}
        onToggleQuickCalc={toggleQuickCalc}
        onRunCommand={stableRibbonRunCommand}
        onUndo={() => handleUndo()}
        onRedo={() => handleRedo()}
        onNewBlank={handleNewBlankDrawing}
        onNewFromTemplate={handleNewFromTemplate}
        onOpenTemplateFile={() => templateInputRef.current?.click()}
        startTemplateId={startupTemplateId(defaults.drawing, defaults.units)}
        onLoadSample={(which) => handleNewFromTemplate(which)}
        onOpenFile={() => openFilesDialogRef.current()}
        fileMenuRecent={recentDrawingsOnly.length ? (close) => (
          <RecentDrawingsList place="menu" entries={recentDrawingsOnly} lang={uiLang} max={8}
            onOpen={(entry) => { close(); void openRecent(entry); }}
            onRemove={(entry) => void removeRecentDrawing(entry.id)}
            onClear={() => void clearRecentDrawings()} />
        ) : undefined}
        fileMenuMyTemplates={recentTemplates.length ? (close) => (
          <MyTemplatesList entries={recentTemplates} lang={uiLang}
            onOpen={(entry) => { close(); void openRecent(entry); }}
            onRemove={(entry) => void removeRecentDrawing(entry.id)} />
        ) : undefined}
        onSaveProject={() => handleSaveProject(undefined, false, undefined, undefined, false, true)}
        onOpenSaveAs={() => handleOpenSaveAs(safeIdx)}
        onSaveAll={() => {
          handleSaveAll();
        }}
        onSaveAllToFolder={() => {
          void handleSaveAllToFolder();
        }}
        onOpenBatchPdf={() => handleOpenBatchExport('pdf-merged')}
        onOpenBatchExport={() => handleOpenBatchExport('dxf-zip')}
        onOpenRenameDrawing={() => handleOpenRenameDrawing(safeIdx)}
        onDuplicateTab={() => handleDuplicateTab(safeIdx)}
        onCloseActiveTab={() => closeTab(safeIdx)}
        onCloseOtherTabs={() => requestCloseOtherTabs(safeIdx)}
        onCloseSavedTabs={handleCloseSavedTabs}
        onCloseAllTabs={requestCloseAllTabs}
        onRestoreAutosave={handleRestoreAutosave}
        onDrawingVersions={getTauriInvoke() ? () => setShowHistory(true) : undefined}
        hasAutosave={hasAutosave}
        tabCount={tabs.length}
        dirtyTabCount={dirtyTabCount}
        closableSavedTabCount={closableSavedTabCount}
        onSaveF2d={() => handleSaveProject(undefined, false, 'f2d')}
        onExportDwg={() => {
          showAcademyFilmForButtonRef.current('DWGOUT');
          void exportWithNestChoice('dwg', (sheets) => handleExportDwg(sheets, true));
        }}
        onExportDxf={() => {
          showAcademyFilmForButtonRef.current('DXFOUT');
          // The packed sheets of a nest are a cutting file: no new question (dxf-xref-tab-01).
          void exportWithNestChoice('dxf', (sheets) => handleExportDxf(sheets, !sheets));
        }}
        onExportLaserDxf={() => {
          // Layer choices apply to the requested scope, including a nest's packed sheets.
          saveLaserCopyRef.current(true);
        }}
        onExportSvg={() => askSvgExport()}
        onExportPng={handleExportPng}
        onAttachImage={() => imageInputRef.current?.click()}
        onImportPdf={() => pdfImportInputRef.current?.click()}
        onImportAi={() => aiImportInputRef.current?.click()}
        onAttachXref={() => {
          reloadXrefTargetIdRef.current = null;
          xrefInputRef.current?.click();
        }}
        onExportETransmit={handleExportETransmit}
        onSaveTemplate={handleSaveTemplate}
        onToggleQuickMeasure={() => {
          if (activeCommand?.name === 'MEASUREGEOM') {
            setActiveCommand(null);
            appendLogs(['MEASUREGEOM: Done.']);
          } else {
            runCommandByName('MEASUREGEOM', false, undefined, 'ribbon');
          }
        }}
        onOpenDialog={(dlg, tab) => openDialog(dlg, tab)}
        onUpdateSettings={updateSettings}
        onSetCurrentLayer={(layerName) => {
          commitDocChange((d) => layerMakeCurrent(d, layerName), false);
          appendLogs([`Current layer set to "${layerName}".`]);
        }}
        linetypeState={linetypeState}
        onChooseLinetype={handleChooseLinetype}
        onToggleTheme={() => saveDefaults({...defaults, theme: theme === 'dark' ? 'light' : 'dark'})}
        onTogglePropsPanel={togglePropsPanel}
        onToggleLayersPanel={toggleLayersPanel}
        onToggleAiPanel={toggleAiPanel}
        onZoomExtents={handleZoomExtents}
        onZoomFactor={handleZoomFactor}
        appUpdate={appUpdate}
        onRibbonUpdateClick={handleRibbonUpdateClick}
      />

      {quickBandShown && (
        <QuickBand
          uiLang={uiLang}
          activeCommand={activeCommand?.name ?? null}
          selectionCount={selectedIds.size}
          paper={doc.activeSpace !== 'model'}
          customAliases={effectiveAliases}
          lispCommands={currentTab.lispCommands}
          isVisible={quickBandIsVisible}
          onRunCommand={stableRibbonRunCommand}
          onHide={hideQuickBand}
          onToggleSuggestions={handleQuickBandSuggestions}
          onClearHistory={handleClearQuickBandHistory}
        />
      )}

      {/* Multi-Document Tabs (scrollable tabs + pinned '+' and 'Restore Autosave' actions — never pushed off-screen!) */}
      <div className="cad-doc-tabs">
        <div
          className="cad-doc-tabs-scroll"
          role="tablist"
          aria-label={trUi('Open drawings', uiLang)}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight' && e.key !== 'Home' && e.key !== 'End') return;
            const list = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('.doc-tab-btn'));
            if (list.length === 0) return;
            const cur = list.indexOf(e.target as HTMLButtonElement);
            if (cur < 0) return;
            e.preventDefault();
            let nextIdx = cur;
            if (e.key === 'ArrowLeft') nextIdx = (cur - 1 + list.length) % list.length;
            else if (e.key === 'ArrowRight') nextIdx = (cur + 1) % list.length;
            else if (e.key === 'Home') nextIdx = 0;
            else if (e.key === 'End') nextIdx = list.length - 1;
            list[nextIdx]?.focus();
          }}
        >
          {tabs.map((t, i) => {
            const tabFileName = tabLabels[i];
            const beditSuffix = t.beditSession ? ` [BEDIT: ${t.beditSession.blockName}]` : '';
            const dirtyMark = t.dirty || t.beditSession?.dirty ? ' *' : '';
            return (
              <div
                key={t.tabId}
                ref={i === safeIdx ? activeTabElRef : null}
                className={`doc-tab ${i === safeIdx ? 'active' : ''}`}
                title={`${tabFileName}${dirtyMark}${beditSuffix} — ${trUi('Right-click for actions · Double-click to rename', uiLang, 'tekstfejl')}`}
                onClick={() => {
                  setActiveTabIdx(i);
                  clearAllCommands();
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setActiveTabIdx(i);
                  handleOpenRenameDrawing(i);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setTabMenuState({
                    open: true,
                    position: { x: e.clientX, y: e.clientY },
                    anchorRect: null,
                    targetTabIdx: i,
                  });
                }}
              >
                <span>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={i === safeIdx}
                    tabIndex={i === safeIdx ? 0 : -1}
                    className="doc-tab-btn"
                    onClick={(e) => {
                      e.stopPropagation();
                      setActiveTabIdx(i);
                      clearAllCommands();
                    }}
                  >
                    {tabFileName}{dirtyMark}
                    {beditSuffix}
                  </button>
                </span>
                {(Boolean(t.fromTemplate) || /\.(dwt|f2dt)$/i.test(tabFileName)) && (
                  <span className="doc-tab-template" title={t.fromTemplate}>{trBi("From template", "Fra skabelon", uiLang)}</span>
                )}
                <button
                  type="button"
                  className="doc-tab-close"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(i);
                  }}
                  aria-label={trFmt('Close {v0}', { v0: tabFileName }, uiLang)}
                  title={trUi("Close Drawing Tab", uiLang)}
                >
                  ×
                </button>
              </div>
            );
          })}
        </div>
        <div className="cad-doc-tabs-actions">
          {!setup && currentTab.example && currentTab.tabId === initialTabId && !currentTab.dirty && !currentTab.editRevision &&
            <StartupDrawingChoice next={isStartupBlankDrawing(defaults.drawing) ? 'blank' : 'sample'} lang={uiLang}
              onChange={(drawing) => saveDefaults({...defaults, drawing})} />}
          <span className="doc-tab-new-split">
            <button
              type="button"
              className="doc-tab-add"
              onClick={() => handleNewBlankDrawing()}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setTabMenuState({ open: false, position: null, anchorRect: null, targetTabIdx: null });
                setTemplateMenuState({
                  open: true,
                  anchorRect: e.currentTarget.getBoundingClientRect(),
                  position: { x: e.clientX, y: e.clientY },
                });
              }}
              title={`${trFmt('New blank {format} tab', { format: defaultDrawingFormat.toUpperCase() }, uiLang)} (${trUi('Ctrl+N in the app · Alt+N in the browser', uiLang)})`}
            >
              +
            </button>
            <button
              ref={newTemplateBtnRef}
              type="button"
              data-testid="tabs-new-template-menu"
              className={`doc-tab-template-btn ${templateMenuState.open ? 'active' : ''}`}
              aria-haspopup="menu"
              aria-expanded={templateMenuState.open}
              aria-label={trUi("New drawing or choose template", uiLang)}
              onClick={() => {
                const anchorRect = newTemplateBtnRef.current?.getBoundingClientRect() ?? null;
                setTabMenuState({ open: false, position: null, anchorRect: null, targetTabIdx: null });
                setTemplateMenuState((prev) =>
                  prev.open
                    ? { open: false, anchorRect: null, position: null }
                    : { open: true, anchorRect, position: null },
                );
              }}
              title={trUi("New drawing or choose template", uiLang)}
            >
              ▾
            </button>
          </span>
          <button
            ref={tabsMenuBtnRef}
            type="button"
            data-testid="tabs-actions-menu"
            className={`doc-tab-add doc-tab-menu-btn ${tabMenuState.open && tabMenuState.targetTabIdx === null ? 'active' : ''}`}
            aria-haspopup="menu"
            aria-expanded={tabMenuState.open}
            onClick={() => {
              const anchorRect = tabsMenuBtnRef.current?.getBoundingClientRect() ?? null;
              setTemplateMenuState({ open: false, anchorRect: null, position: null });
              setTabMenuState((prev) =>
                prev.open && prev.targetTabIdx === null
                  ? { open: false, position: null, anchorRect: null, targetTabIdx: null }
                  : {
                      open: true,
                      position: null,
                      anchorRect,
                      targetTabIdx: null,
                    },
              );
            }}
            aria-label={
              trBi("Tab Actions: Save All, Export All as PDF, Close Others, Close All…", "Fanehandlinger: Gem alle, Eksportér alle som PDF, Luk andre, Luk alle…", uiLang)
            }
            title={
              trBi("Tab Actions: Save All, Export All as PDF, Close Others, Close All…", "Fanehandlinger: Gem alle, Eksportér alle som PDF, Luk andre, Luk alle…", uiLang)
            }
          >
            ⋯
          </button>
          {hasAutosave && (
            <button
              type="button"
              className="mini-btn tabs-recovery-btn"
              data-testid="tabs-restore-autosave"
              data-recovery-opener
              aria-expanded={recoveryCardShown}
              style={{ flex: '0 0 auto', fontSize: 11 }}
              onClick={() => (recoveryCardShown ? laterRecovery() : handleRestoreAutosave())}
              title={trUi('Show the unsaved drawings Desk2D kept', uiLang, 'recovery')}
            >
              ↺ {trUi('Unsaved work', uiLang, 'recovery')} ({recoveryRowsList.length})
            </button>
          )}
        </div>
      </div>
      {recoveryNotice && (
        <div className="recovery-notice" role="status" data-testid="recovery-notice">
          <span>{trUi(recoveryNotice, uiLang, 'recovery')}</span>
          <button type="button" className="mini-btn" onClick={() => setRecoveryNotice(null)} aria-label={trUi('Close', uiLang)}>×</button>
        </div>
      )}

      {/* Main Docked Workspace */}
      <main ref={workspaceRef} className={`cad-workspace tier-${workspaceTier}`} aria-label={trUi('Drawing workspace', uiLang)}>
        {(['left', 'right'] as const).map((side) => (
          <SidePanelEdgeRail
            key={side}
            side={side}
            tabs={edgeTabsForSide(
              sidePanelLayout,
              panelPinned,
              // Phone drawers cover the canvas edge, so every panel keeps its tab there as a switcher.
              isNarrowViewport ? { props: false, layers: false } : { props: showPropsPanel, layers: showLayersPanel },
              side,
            ).filter(
              // A closed, pinned Layers dock gives its right-edge slot to a Tool panel, Symbols, Scripts or AI dock
              // while one of those is open (Wave 1A); its tab returns when they close.
              (id) =>
                !(
                  id === 'layers' &&
                  panelPinned.layers &&
                  sidePanelLayout.layers.side === 'right' &&
                  !isNarrowViewport &&
                  (toolPanel || (symbolPaletteOpen && (doc.activeSpace === 'model' || !!activePaperLayout(doc))) || scriptConsole.open || showAiPanel)
                ),
            )}
            badges={{ props: selectedIds.size, layers: 0 }}
            visible={{ props: showPropsPanel, layers: showLayersPanel }}
            // Phone drawers never auto-hide: no hover-open and no auto-hide tooltip there.
            pinned={
              isNarrowViewport
                ? { props: true, layers: true }
                : { props: !panelAutoHide.props, layers: !panelAutoHide.layers }
            }
            uiLang={uiLang}
            onOpen={(id, viaKeyboard) => (id === 'props' ? openPropsPanel(Boolean(viaKeyboard)) : (openLayersPanel(), viaKeyboard && focusSidePanel('layers')))}
          />
        ))}
        {showPropsPanel && !(activeCommand?.name === 'ISOLINK' &&
          (activeCommand.mode === 'ADD' || activeCommand.mode === 'REMOVE') &&
          window.innerWidth < WORKSPACE_WIDE_MIN_PX) && (
          <PropertiesPanel
            doc={doc}
            selectedIds={selectedIds}
            blockEditorFields={currentTab.beditSession?.fields}
            uiLang={uiLang}
            onUpdateEntities={(updater, undoLabel) => commitDocChange((d) => mapSpaceEntities(d, updater), true, { undoLabel: undoLabel ?? 'Properties' })}
            onUpdateDoc={(patch, opts) => commitDocChange(patch, true, { ...opts, undoLabel: opts?.undoLabel ?? 'Properties' })}
            onAddBlockField={() => openModal('attributes', 'define')}
            onUpdateCustomProperties={(nextProps) =>
              commitDocChange(
                (d) => ({
                  ...d,
                  customProperties: Object.keys(nextProps).length > 0 ? nextProps : undefined,
                }),
                true,
                { undoLabel: 'Properties' },
              )
            }
            onSelectIds={setSelectedIds}
            onJoinMore={(id) => {
              const pick = startCommand('JOIN', doc, new Set()).nextState;
              if (!pick) return;
              setCommandOutcome(null);
              setSelectedIds(new Set([id]));
              setActiveCommand({ ...pick, entityIds: [id] });
            }}
            onClose={closePropsPanelByUser}
            onIsoLinkAction={(linkId, keyword) => {
              const res = isoLinkAction(doc, linkId, keyword);
              if (res) applyActionResult(res, false, true);
            }}
            dockSide={sidePanelLayout.props.side}
            dockFlyout={!panelPinned.props && !isNarrowViewport}
            dockControls={propsDockControls}
            showCutListMeta={isFeatureEnabled('cam_nesting', showPreviewFeatures)}
            editFocusRequest={propsEditFocus}
            activeTableCell={activeTableCell}
            onActiveTableCellChange={setActiveTableCell}
          />
        )}

        <CanvasErrorBoundary resetKey={currentTab.tabId}>
        <CadCanvas
          drawingTabId={currentTab.tabId}
          draftSink={draftSink}
          commandCursor={cursorWorldRef}
          commandTracking={trackingAnchorRef}
          submitCommandDraft={() => cliActions.current?.submit()}
          clearCommandDraft={() => cliActions.current?.clear()}
          onLeaveReferenceAngle={(value, backwards) => cliActions.current?.leaveReferenceAngle(value, backwards)}
          doc={doc}
          selectedIds={selectedIds}
          activeCommand={activeCommand}
          theme={theme}
          modalOpen={Boolean((dialog && dialog !== 'parameters' && dialog !== 'constraints') || confirmRequest || downloadQuestion || closeConfirmState || windowClosePrompt || commaQuestion)}
          keepDrawingWhole={fileCardShown || (activeCommand?.name === 'SMARTDIM' && !!activeCommand.pendingEntities?.length)}
          promptDock={activeCommand?.name === 'SMARTDIM' ? smartDimDock : null}
          quickMeasureActive={activeCommand?.name === 'MEASUREGEOM' && activeCommand.mode === 'QUICK'}
          compareOverlay={currentTab.compareOverlay}
          uxOverlay={uxOverlay}
          uxSafeInsets={{
            left:
              !isNarrowViewport &&
              ((showPropsPanel && !panelPinned.props && sidePanelLayout.props.side === 'left') ||
                (showLayersPanel && !panelPinned.layers && sidePanelLayout.layers.side === 'left'))
                ? 300
                : 0,
            right:
              !isNarrowViewport &&
              ((showLayersPanel && !panelPinned.layers && sidePanelLayout.layers.side === 'right') ||
                (showPropsPanel && !panelPinned.props && sidePanelLayout.props.side === 'right'))
                ? 300
                : 0,
            top: activeCommand ? 52 : 8,
            bottom: commandOutcome ? 64 : 8,
          }}
          overlayPanels={
            <>
              {currentTab.compareSession ? (
                <CompareResultsPanel
                  session={currentTab.compareSession}
                  currentTabNumber={safeIdx + 1}
                  comparedTabNumber={tabs.findIndex(t => t.tabId === currentTab.compareSession?.comparedTabId) + 1}
                  doc={doc}
                  hasActiveCommand={Boolean(activeCommand)}
                  parametricDockOpen={dialog === 'parameters' || dialog === 'constraints'}
                  comparedDoc={(() => {
                    // Another tab (never this one: a "Save As" revision keeps the same id), preferring the same name.
                    const s = currentTab.compareSession;
                    const byTab = s?.comparedTabId ? tabs.find((t) => t.tabId === s.comparedTabId && t !== currentTab) : undefined;
                    // At real size in this drawing's unit, as Compare compared it (the same object while unchanged).
                    if (byTab) return compareDocInUnits(byTab.beditSession ? byTab.beditSession.savedDoc : byTab.doc, doc.settings);
                    // Closing the chosen tab must not silently substitute a copy with the same document id.
                    if (s?.comparedTabId) return null;
                    const docs = tabs.filter((t) => t !== currentTab).map((t) => (t.beditSession ? t.beditSession.savedDoc : t.doc)).filter((d) => d.id === s?.comparedDocId);
                    const found = docs.find((d) => d.name === s?.comparedName) ?? docs[0];
                    return found ? compareDocInUnits(found, doc.settings) : null;
                  })()}
                  onChangeSession={(session) =>
                    mutateTab((tab) => ({ ...tab, compareSession: session, compareOverlay: compareSessionOverlay(session) }))
                  }
                  onCommitDoc={(patch, pushUndo = true, opts) =>
                    commitDocChange(patch, pushUndo, { undoLabel: 'DWG Compare', ...opts })
                  }
                  onLog={appendLogs}
                  onZoomWindow={handleZoomWindow}
                  onSelectIds={setSelectedIds}
                  onDownloadBlob={(blob, filename) =>
                    downloadBlobWithUsage(blob, filename, filename, 'compare')
                  }
                  onReopenCompare={() => openModal('compare', 'retry')}
                />
              ) : null}
              <CommandOutcomeBar
                outcome={auditWithCleanup}
                dock={commandOutcome?.cmd === 'SMARTDIM' ? smartDimDock : null}
                canUndoTop={Boolean(
                  commandOutcome &&
                    commandOutcome.undoDepth !== undefined &&
                    commandOutcome.tabId === currentTab.tabId &&
                    (currentTab.beditSession
                      ? currentTab.beditSession.undoStack.length
                      : currentTab.undoStack.length) === commandOutcome.undoDepth,
                )}
                uiLang={uiLang}
                camera={doc.activeSpace === 'model' ? doc.camera : undefined}
                onZoom={
                  commandOutcome?.bounds
                    ? () => {
                        const win = fitWindowInCurrentCanvas(boundsToPaddedWindow(commandOutcome.bounds!, 20));
                        handleZoomWindow(win[0], win[1]);
                        if (commandOutcome.selectOnShow && commandOutcome.tabId === currentTab.tabId) {
                          setSelectedIds(new Set(commandOutcome.selectOnShow));
                        }
                        if (
                          (commandOutcome.removedEntities && commandOutcome.removedEntities.length > 0) ||
                          (commandOutcome.changedIds && commandOutcome.changedIds.length > 0) ||
                          (commandOutcome.gapPoints && commandOutcome.gapPoints.length > 0)
                        ) {
                          setUxOverlay((prev) => ({
                            ...(prev ?? {}),
                            flash: {
                              removedEntities: commandOutcome.removedEntities,
                              changedIds: commandOutcome.changedIds,
                              gapPoints: commandOutcome.gapPoints,
                              bounds: commandOutcome.bounds,
                              startedAt: performance.now(),
                              durationMs: 1500,
                            },
                          }));
                        }
                      }
                    : undefined
                }
                onUndo={() => {
                  handleUndo(false);
                  setCommandOutcome(null);
                  setUxOverlay((prev) => {
                    const next = prev?.gapFor?.whenIdle ? withoutGapMarks(prev) : prev;
                    return next?.flash ? { ...next, flash: null } : next;
                  });
                }}
                onDismiss={() => {
                  setCommandOutcome(null);
                  setUxOverlay((prev) => {
                    const next = (prev?.gapFor?.whenIdle || prev?.gapFor?.command === 'HATCHLEAKS') ? withoutGapMarks(prev) : prev;
                    return next?.flash ? { ...next, flash: null } : next;
                  });
                }}
              />
            </>
          }
          activeBeditBlock={currentTab.beditSession?.blockName ?? null}
          activeTraceName={activeTrace?.name ?? null}
          cancelToken={cancelToken}
          gripCancelToken={gripCancelToken}
          zoomSignal={zoomSignal}
          onActiveZoomChange={setActivePaneZoom}
          onViewLimit={handleViewLimit}
          onSaveBedit={handleSaveBedit}
          blockEditorFields={currentTab.beditSession?.fields}
          onCloseBedit={() => handleCloseBedit()}
          beditCloseConfirm={currentTab.beditSession?.closeConfirm}
          onConfirmCloseBedit={(discard) => {
            if (discard) handleCloseBedit(true);
            else {
              setBeditCloseConfirm(false);
              appendLogs(['BCLOSE: Kept editing.']);
            }
          }}
          onExitTrace={() => {
            // An unfinished drawing command (e.g. LINE after its first point) must not continue into the drawing.
            const unfinished = activeCommand?.name;
            if (unfinished) {
              if (unfinished === 'BLOCK_PICK') setBlockCreateDraft(null);
              pendingWorkflowDoneRef.current = null;
              setActiveCommand(null);
              setSuspendedStack([]);
            }
            commitDocChange((d) => ({ ...d, activeTraceId: null }), false);
            appendLogs([
              `TRACE: Exited active review trace. New objects now draw on the base model.${unfinished ? ` (The unfinished ${unfinished} was cancelled.)` : ''}`,
            ]);
          }}
          onCameraChange={(cam: CameraState) => commitDocChange((d) => ({ ...d, camera: cam }), false)}
          onSelectChange={(ids) => {
            setSelectedIds(ids);
            setCommandOutcome((prev) => outcomeAfterCanvasClick(prev));
          }}
          commaMode={commandComma}
          onCommandPoint={handleCanvasPoint}
          onPowerTrim={handlePowerTrim}
          onCommandStroke={handleCanvasStroke}
          onCommandInput={handleTypedCanvasInput}
          onCursorCommaAsk={handleCursorCommaAsk}
          onCursorCommaLog={handleCursorCommaLog}
          onCursorCommaRefuse={handleCursorCommaRefuse}
         
          onFinishOrRepeat={() => handleCliSubmit('')}
          onCancelCommand={handleCancel}
          onPlaceFieldValues={handlePlaceFieldValues}
          onPlaceFieldDraft={handlePlaceFieldDraft}
          onGripCommit={(gripEntityId, gripHandleId, newPos) => {
            if (doc.activeTraceId) {
              appendLogs(['TRACE mode active: base drawing is protected (read-only). Exit Trace to edit base geometry.']);
              return;
            }
            // papirrum-skriv trin 3: a grip of a sheet object moves that object on the sheet only (paper mm).
            if (doc.activeSpace !== 'model') {
              if (!activePaperLayout(doc)) return;
              commitDocChange(sheetGripMove(doc.activeSpace, gripEntityId, gripHandleId, newPos), true, {
                onOutcome: (applied, rejected) => {
                  if (applied && !rejected) appendLogs([trBi('Grip edit applied.', 'Grebsændring udført.', uiLang)]);
                },
              });
              return;
            }
            // A sketch dimension's end grip drags the line end / polyline corner it measures (one object for the user).
            const viaSketchDim = sketchDimensionGripTarget(doc, gripEntityId, gripHandleId);
            const entityId = viaSketchDim?.entityId ?? gripEntityId;
            const gripId = viaSketchDim?.gripId ?? gripHandleId;
            const gripTarget = doc.entities.find((e) => e.id === entityId);
            const constraints = doc.constraints ?? [];
            const hasFix =
              constraints.some((c) => isWholeEntityFix(c) && c.entityIds.includes(entityId)) ||
              (gripTarget !== undefined &&
                movesPinnedPoint(constraints, applyEntityGripMove(gripTarget, gripId, newPos, doc), undefined, {
                  entity: gripTarget,
                  constraints,
                }));
            if (hasFix) {
              appendLogs([paramMsg('fixedCount', { n: 1 }, uiLang)]);
              return;
            }
            const hasAnyConstraint = (doc.constraints ?? []).some((c) => c.entityIds.includes(entityId));
            const origEnt = hasAnyConstraint ? doc.entities.find((e) => e.id === entityId) : undefined;
            if (origEnt) {
              const movedPreview = applyEntityGripMove(origEnt, gripId, newPos, doc);
              if (hasCollapsedEntityGeometry(origEnt, movedPreview, true)) {
                appendLogs([paramMsg('gripCollapse', undefined, uiLang)]);
                return;
              }
            }
            // A bound figure keeps its origin: only the corners its dimensions leave free follow the grip, and when
            // nothing can follow the drawing stays as it is (greb-paa-bundet-01).
            const bound = planBoundGrip(doc, entityId, gripId, newPos, uiLang);
            if (bound.kind === 'held' || bound.kind === 'rejected') {
              appendLogs([bound.message]);
              if (bound.kind === 'held') {
                const blockerIds = bound.blockerIds;
                publishOutcome({
                  cmd: 'GRIP',
                  summary: bound.message,
                  tone: 'warn',
                  changedIds: bound.entityIds,
                  ...(bound.actionLabel && blockerIds.length
                    ? {
                        extraAction: {
                          label: bound.actionLabel,
                          tone: 'primary' as const,
                          testId: 'grip-held-change-btn',
                          onClick: () => openModal('parameters', `ids:${blockerIds.join(',')}`),
                        },
                      }
                    : {}),
                });
              }
              return;
            }
            const logApplied = (note?: string) => {
              const field = currentTab.beditSession?.fields.get(entityId);
              appendLogs([field ? `BEDIT: Moved field "${field.tag}".` : trBi('Grip edit applied.', 'Grebsændring udført.', uiLang), ...(note ? [note] : [])]);
            };
            if (bound.kind === 'moved') {
              const solvedDoc = bound.doc;
              const note = bound.note;
              commitDocChange((d) => (d === doc ? solvedDoc : d), true, {
                skipConstraintSolve: true,
                undoLabel: 'Grip edit',
                onOutcome: (applied, rejected) => {
                  if (applied && !rejected) logApplied(note);
                },
              });
              return;
            }
            commitDocChange(
              (d) => {
                const index = d.entities.findIndex((entity) => entity.id === entityId);
                if (index === -1) return d;
                const entity = d.entities[index];
                const moved = applyEntityGripMove(entity, gripId, newPos, d);
                if (moved === entity) return d;
                const entities = d.entities.slice();
                entities[index] = moved;
                const changed = { ...d, entities };
                return entity.type === 'insert' ? trackUnlinkedDimensionsInPatch(d, changed, 'MOVE') : changed;
              },
              true,
              {
                priorityEntityIds: new Set([entityId]),
                solveAnchors: sketchGripAnchor(doc, entityId, gripId),
                undoLabel: 'Grip edit',
                onOutcome: (applied, rejected, finalDoc) => {
                  if (!applied || rejected) return;
                  // Never report an applied grip edit when the rules put everything back where it was. The dragged
                  // object itself is compared too: a dimension value or text place has no rule point (maal-tekst-udenfor-01).
                  const sameEntity = () =>
                    JSON.stringify(doc.entities.find((e) => e.id === entityId)) === JSON.stringify(finalDoc?.entities.find((e) => e.id === entityId));
                  if (finalDoc && largestShift(doc, finalDoc) <= 1e-9 && sameEntity()) appendLogs([paramMsg('gripNoChange', undefined, uiLang)]);
                  else {
                    logApplied();
                    if (gripTarget?.type === 'insert' && finalDoc) showUnlinkedDimensions(finalDoc, true);
                  }
                },
              },
            );
          }}
          onDynamicGripCommit={(entityId, gripId, newPos) => {
            if (doc.activeTraceId) {
              appendLogs(['TRACE mode active: base drawing is protected (read-only). Exit Trace to edit base geometry.']);
              return;
            }
            commitDocChange(
              (d) => trackUnlinkedDimensionsInPatch(d, {
                ...d,
                entities: d.entities.map((e) =>
                  e.id === entityId && e.type === 'insert' ? applyDynamicGripAction(e, gripId, newPos, d) : e,
                ),
              }, 'STRETCH'),
              true,
              { undoLabel: 'Grip edit', onOutcome: (applied, rejected, finalDoc) => {
                if (applied && !rejected && finalDoc) showUnlinkedDimensions(finalDoc, true);
              } },
            );
            appendLogs([`Dynamic Block grip updated on ${entityId}.`]);
          }}
          onUpdateConstraint={handleUpdateConstraint}
          onDeleteConstraint={handleDeleteConstraint}
          onSketchDimValue={isFeatureEnabled('sketch_dimensions', showPreviewFeatures) ? handleSketchDimValue : undefined}
          onDoubleClickEdit={handleDoubleClickEdit}
          onEditTitleBlock={handleEditTitleBlock}
          activeTableCell={activeTableCell}
          onFocusTableCell={(id, row, col) => handleFocusTableCell(id, row, col)}
          onSketchDimMakeDriven={isFeatureEnabled('sketch_dimensions', showPreviewFeatures) ? handleSketchDimMakeDriven : undefined}
          constraintFocusRequest={constraintFocusRequest}
          onSelectedConstraintChange={setCanvasSelectedConstraintId}
          onShowHiddenConstraints={(ids: string[]) => {
            // Filter the panel by the hidden constraints themselves; the drawing selection stays as it was, so a
            // later Delete can never erase geometry the user did not pick.
            openModal('parameters', `ids:${ids.join(',')}`);
          }}
          uiLang={uiLang}
          onQuickApplyConstraint={handleQuickApplyConstraint}
          onCursorMove={handleCursorMove}
          onZoomExtents={handleZoomExtents}
          onCopyClip={handleCopyClip}
          onPasteClip={handlePasteClip}
          onEraseSelected={handleEraseSelected}
          onRunCommand={runCommandByName}
          canvasRefExternal={canvasRef}
        />
        </CanvasErrorBoundary>

        {academyActive && academyPanel && (
          // Docked beside the canvas (never over the drawing), before the right-hand Properties dock.
          <AcademyPanel
            showPreviewFeatures={showPreviewFeatures}
            hiddenTabs={hiddenRibbonTabs}
            cmd={academyPanel.cmd}
            film={academyPanel.film}
            collapsed={academyCollapsed}
            uiLang={uiLang}
            onToggleCollapsed={toggleAcademyCollapsed}
            onClose={closeAcademyPanel}
            view={academyView}
            onChangeView={changeAcademyView}
            width={academyWidth !== null ? clampAcademyPanelWidth(academyWidth, window.innerWidth) : null}
            onResize={resizeAcademyPanel}
            onPlayed={academyPlayed}
          />
        )}

        {symbolPaletteOpen && (doc.activeSpace === 'model' || !!activePaperLayout(doc)) && (
          <SymbolPalettePanel
            doc={doc}
            placing={
              activeCommand?.name === 'PLACEBLOCK'
                ? {
                    blockName:
                      placingSymbol && placingSymbol.key === activeCommand.pendingText
                        ? placingSymbol.label
                        : (activeCommand.pendingText ?? ''),
                    blockKey: activeCommand.pendingText ?? '',
                    relayTag: activeCommand.relayTag,
                    sourceName:
                      placingSymbol && placingSymbol.key === activeCommand.pendingText ? placingSymbol.sourceName : (activeCommand.pendingText ?? ''),
                    count: activeCommand.step ?? 0,
                    rotDeg: displayNorthAngle(activeCommand.pendingText, activeCommand.numbers?.[2] ?? 0),
                    flipped: (activeCommand.numbers?.[0] ?? 1) < 0,
                    scale: Math.abs(activeCommand.numbers?.[0] ?? 1),
                  }
                : null
            }
            onRelayTagChange={(relayTag) => setActiveCommand(prev =>
              prev?.name === 'PLACEBLOCK' ? { ...prev, relayTag } : prev
            )}
            onPlaceSymbol={(block, displayName, scale, rotDeg, symbolId) => {
              if (symbolId?.startsWith(MY_BLOCK_ID_PREFIX)) handleStartPlaceMyBlock(symbolId.slice(MY_BLOCK_ID_PREFIX.length), scale, scale, rotDeg, 'palettes');
              else handleStartPlaceSymbol(block, displayName, scale, rotDeg, 'palettes');
            }}
            weldValues={activeCommand?.blockValues?.values}
            onWeldChange={(block, values) => {
              if (placingSymbol && activeCommand?.name === 'PLACEBLOCK') {
                handleStartPlaceSymbol(block, placingSymbol.label, 1, activeCommand.numbers?.[2] ?? 0, 'palettes', values);
              }
            }}
            onPlaceEntry={(entry, scale, rotDeg) => handleStartPlaceEntry(entry, scale, scale, rotDeg, 'palettes')}
            onActiveSizeChange={(change) => {
              setActiveCommand((prev) => (prev ? rescalePlaceBlockState(prev, change) : prev));
              appendLogs(['SYMBOLS: The symbol on the cursor now uses the new size (the tile shows its real size).']);
            }}
            onOpenStandardParts={(kind) => openModal('v5Studio', kind ? `stdpart:${kind}` : 'stdpart')}
            onSaveFolder={(result) => {
              // My Blocks are kept on this computer, not in the drawing (mine-blokke-vaek-01): the drawing does not change.
              if (result.ok) {
                appendLogs([`TOOLPALETTES: Saved ${result.count} drawing ${result.count === 1 ? 'block' : 'blocks'} to My Blocks on this computer.`]);
              } else {
                appendLogs([result.reason === 'quota'
                  ? 'TOOLPALETTES: My Blocks were not saved: there is no room left on this computer.'
                  : 'TOOLPALETTES: My Blocks were not saved: this browser does not allow storing them.']);
              }
            }}
            pickingNorth={activeCommand?.mode === 'NORTH_BASE' || activeCommand?.mode === 'NORTH_DIRECTION'}
            onNorthAngle={angle => setActiveCommand(prev => {
              if (prev?.name !== 'PLACEBLOCK') return prev;
              if (angle === undefined) return { ...prev, mode: prev.mode === 'PLACE' ? 'NORTH_BASE' : 'PLACE', points: [] };
              const input = handleCommandInputInSpace(prev, 'A', doc, null, 0).nextState;
              return input ? handleCommandInputInSpace(input, String(angle), doc, null, 0).nextState : prev;
            })}
            onRotate={(delta) => handleCliSubmit(delta < 0 ? 'R-90' : 'R90')}
            onFlip={() => handleCliSubmit('F')}
            onDone={() => finishPlaceBlock()}
            onClose={() => {
              // an explicit finish (also from the Angle…/Scale… prompt): never a live stamp behind a closed palette
              finishPlaceBlock();
              setSymbolPaletteOpen(false);
              if (layersHiddenForSymbolsRef.current) {
                layersHiddenForSymbolsRef.current = false;
                if (panelPinnedRef.current.layers) setShowLayersPanel(true);
              }
            }}
            onRunCommand={(cmd) => {
              finishPlaceBlock(` — starting ${cmd}`);
              setTimeout(() => runCommandByNameRef.current?.(cmd), 0);
            }}
          />
        )}

        {showLayersPanel && (
          <LayerManager
            doc={doc}
            uiLang={uiLang}
            layerStatesExpanded={layerStatesExpanded}
            onToggleLayerStates={() => setLayerStatesExpanded((v) => !v)}
            onSaveLayerState={(name) => {
              commitDocChange((d) => saveLayerState(d, name), true, { undoLabel: `Save Layer State "${name}"` });
              appendLogs([`LAYERSTATE: Saved snapshot "${name}".`]);
            }}
            onRestoreLayerState={(id) => {
              const target = (doc.layerStates ?? []).find((ls) => ls.id === id);
              commitDocChange((d) => restoreLayerState(d, id), true, { undoLabel: `Restore Layer State "${target?.name ?? id}"` });
              appendLogs([`LAYERSTATE: Restored snapshot "${target?.name ?? id}".`]);
            }}
            onDeleteLayerState={(id) => {
              const target = (doc.layerStates ?? []).find((ls) => ls.id === id);
              commitDocChange(
                (d) => ({ ...d, layerStates: (d.layerStates ?? []).filter((ls) => ls.id !== id) }),
                true,
                { undoLabel: `Delete Layer State "${target?.name ?? id}"` },
              );
              appendLogs([`LAYERSTATE: Deleted snapshot "${target?.name ?? id}".`]);
            }}
            onSetCurrentLayer={(name) => {
              if (name === doc.currentLayer) return;
              commitDocChange((d) => layerMakeCurrent(d, name), false);
              appendLogs([`Current layer set to "${name}".`]);
            }}
            onAddLayer={(layer: Layer) => {
              if (doc.activeTraceId) {
                appendLogs(['TRACE mode active: exit Trace before adding layers to the base drawing.']);
                return;
              }
              commitDocChange(
                (d) => {
                  const stamped: Layer = {
                    ...layer,
                    handle: layer.handle ?? allocateUniqueTableHandle(LAYER_HANDLE_PREFIX, layer, d.layers),
                  };
                  // A new layer keeps the current layer, as in other 2D CAD: the notice offers Make current.
                  return { ...d, layers: [...d.layers, stamped] };
                },
                true,
                { undoLabel: 'Layers' },
              );
              appendLogs([`Created layer "${layer.name}".`]);
              const notice = trFmt('Layer "{name}" created. You are still drawing on "{current}".', { name: layer.name, current: doc.currentLayer }, uiLang);
              newLayerNotice.current = { notice, tabId: currentTab.tabId, layer: layer.name };
              setFileNotice(notice);
            }}
            onUpdateLayer={(name, patch) => {
              // The current layer is never frozen: new objects on it would be invisible (gns-lag-blokke-01).
              if (patch.frozen === true && name.toLowerCase() === doc.currentLayer.toLowerCase()) {
                const refused = historyLine(FREEZE_CURRENT_REFUSED, { cmd: 'LAYER', layer: doc.currentLayer });
                appendLogs([refused]);
                setFileNotice(commandHistoryLine(refused, uiLang));
                return;
              }
              const isViewOnly = Object.keys(patch).every((k) => k === 'visible' || k === 'frozen');
              if (doc.activeTraceId && !isViewOnly) {
                appendLogs(['TRACE mode active: exit Trace before modifying base layer properties (lock/color/linetype).']);
                return;
              }
              commitDocChange(
                (d) => ({
                  ...d,
                  layers: d.layers.map((l) => (l.name === name ? { ...l, ...patch } : l)),
                }),
                !doc.activeTraceId,
                { undoLabel: 'Layers' },
              );
            }}
            onDeleteLayer={(name) => {
              if (name === '0') return;
              if (doc.activeTraceId) {
                appendLogs(['TRACE mode active: exit Trace before deleting layers from the base drawing.']);
                return;
              }
              const content = layerContent(doc, name);
              if (content.total > 0) {
                setLayerDeleteRequest({ layer: name, content });
                return;
              }
              const wasCurrent = sameTableName(doc.currentLayer, name);
              commitDocChange((d) => layerDeleteToZero(d, name), true, { undoLabel: 'Layers' });
              appendLogs([
                `Deleted layer "${name}" (all entities moved to layer 0).${wasCurrent ? ' Current layer is now 0.' : ''}`,
                ...(xrefHasLayer(doc, name) ? [historyLine(XREF_LAYER_UNCHANGED_NOTE, { cmd: 'LAYER', layer: name })] : []),
              ]);
            }}
            onIsolateLayer={(name) => {
              commitDocChange((d) => isolateLayerDoc(d, name), !doc.activeTraceId, { undoLabel: 'Layer Isolate' });
              appendLogs([`Isolated layer "${name}". (Use LAYUNISO to restore.)`]);
            }}
            onShowAllLayers={showAllLayers}
            onUpdateXrefLayer={(xrefName, source, patch) => {
              // The host's settings of `x|A` on every insertion of the Xref; its file is not changed (one undo step).
              commitDocChange((d) => setXrefLayerProps(d, xrefName, [source], patch), !doc.activeTraceId, { undoLabel: 'Layers' });
            }}
            onClose={closeLayersPanel}
            dockSide={sidePanelLayout.layers.side}
            dockFlyout={!panelPinned.layers && !isNarrowViewport}
            dockControls={layersDockControls}
          />
        )}

        {/* Keep calculator entries in this window while its dock is closed. */}
        <QuickCalcPanel drawingUnit={doc.settings.units} open={toolPanel?.id === 'calc'} uiLang={uiLang} onClose={closeToolPanel} />
        {toolPanel && toolPanel.id !== 'calc' && (
          <PanelUndoContext.Provider value={dockUndo}>
          <ToolDockHost
            panel={toolPanel}
            doc={doc}
            drawingKey={currentTab.tabId}
            selectedIds={selectedIds}
            defaultCenter={cursorWorldRef.current}
            uiLang={uiLang}
            editArrayId={toolPanel.tab?.startsWith('edit:') ? toolPanel.tab.slice(5) : undefined}
            subscribeCursor={subscribeCursorWorld}
            onStopPick={stopArrayPick}
            pickedArrayCenter={pickedArrayCenter}
            pickedArrayPathId={pickedArrayPathId}
            pickingKind={
              activeCommand?.name === 'UX_PICK' && (activeCommand.mode === 'array-center' || activeCommand.mode === 'array-path')
                ? activeCommand.mode
                : null
            }
            onStartPickArrayCenter={(current) => {
              setActiveCommand({
                name: 'UX_PICK',
                mode: 'array-center',
                step: 0,
                points: [],
                options: [],
                // @dx,dy counts from the center in the panel fields.
                ...(current ? { basePoint: { x: current.x, y: current.y } } : {}),
                prompt: 'ARRAY: Click the center or type x,y (OSNAP active · Esc to cancel):',
              });
            }}
            onStartPickArrayPath={() => {
              setActiveCommand({
                name: 'UX_PICK',
                mode: 'array-path',
                step: 0,
                points: [],
                options: [],
                prompt: 'ARRAYPATH: Click a line, arc, circle, polyline or spline on canvas (Esc to cancel):',
              });
            }}
            onPickArrayObjects={() => {
              closeToolPanel();
              runCommandByName('ARRAY', false, new Set());
            }}
            onArrayRect={(rows, cols, rowSp, colSp) => commitArrayCreation({ kind: 'rect', rows, cols, rowSp, colSp })}
            onArrayPolar={(center, count, fillDeg, rotateItems) => commitArrayCreation({ kind: 'polar', center, count, fillDeg, rotateItems })}
            onArrayPath={(pathEntityId, mode, value, align) => commitArrayCreation({ kind: 'path', pathEntityId, mode, value, align })}
            onUpdateArray={(arrayId, patch) => {
              const check = updateAssociativeArray(doc, arrayId, patch);
              if (check.itemCount === 0) {
                appendLogs(['ARRAYEDIT: The array no longer exists.']);
                return;
              }
              if (check.error) {
                appendLogs([`ARRAYEDIT: ${check.error}`]);
                return;
              }
              commitDocChange((d) => updateAssociativeArray(d, arrayId, patch).doc, true, { undoLabel: `Edit Array (${check.itemCount} items)` });
              appendLogs(arrayEditLogs(check));
            }}
            onClose={closeToolPanel}
            onCommitDoc={(patch, pushUndo = true, opts) => {
              const fallback = defaultToolPanelUndoLabel(toolPanel.id);
              commitDocChange(patch, pushUndo, fallback && !opts?.undoLabel ? { ...opts, undoLabel: fallback } : opts);
            }}
            onLog={appendLogs}
            onSelectIds={setSelectedIds}
            onZoomWindow={handleZoomWindow}
            onRestoreCamera={(cam) => commitDocChange((d) => ({ ...d, camera: cam }), false)}
            onSaveNamedView={(name) => {
              const nv: NamedView = { id: createId('view'), name, camera: { ...doc.camera } };
              commitDocChange((d) => ({ ...d, namedViews: [...d.namedViews, nv] }), false);
              appendLogs([`VIEW: Saved named view "${name}".`]);
            }}
            onDeleteNamedView={(id) => {
              commitDocChange((d) => ({ ...d, namedViews: d.namedViews.filter((v) => v.id !== id) }), false);
            }}
            onStartPlaceTable={(tableEntity, label) => {
              const st = createPlaceTableCommandState(tableEntity as TableEntity, label);
              setActiveCommand(st);
              appendLogs([`${label}: Click on the drawing to place (OSNAP active, Esc to cancel).`]);
            }}
            onStartDialogPick={(dlgId) => {
              setActiveCommand(createDialogPickCommandState(dlgId));
              appendLogs([`${dlgId.toUpperCase()}: Select objects on the canvas and press Enter.`]);
            }}
            onStartSectionStylePick={handleStartSectionStylePick}
            onStartCommandState={(st) => {
              setActiveCommand(st);
              appendLogs([st.prompt]);
            }}
            onSwitchSpace={switchSpace}
            blockEditor={Boolean(currentTab.beditSession)}
            onRunHostAction={(action) => {
              if (action === 'open') openFilesDialogRef.current();
              if (action === 'layers') openLayersPanel();
              if (action === 'dxf') handleExportDxf();
              if (action === 'plot') {
                closeToolPanel();
                const ret = plotReturnSourceRef.current;
                plotReturnSourceRef.current = null;
                openModal('plot', ret && ret.tabId === currentTab.tabId ? `source:${ret.sourceId}` : undefined);
              }
              // The Pre-Export Check hands its laser findings on to Laser Studio (AILASER), which applies the same rules.
              if (action.startsWith('command:')) {
                closeToolPanel();
                const cmd = action.slice('command:'.length);
                if (cmd === 'AILASER') setAiLaserLoadDrawing(true);
                setTimeout(() => runCommandByNameRef.current?.(cmd), 0);
              }
            }}
            onUxOverlayChange={setUxOverlay}
            onPublishOutcome={(out) => publishOutcome(out, doc)}
          />
          </PanelUndoContext.Provider>
        )}

        {scriptConsole.open && (
          <ScriptConsolePanel
            lang={scriptConsole.lang}
            onLangChange={(lang) => setScriptConsole((c) => ({ ...c, lang }))}
            buffers={scriptBuffers}
            onBufferChange={(lang, next) => setScriptBuffers((b) => ({ ...b, [lang]: next }))}
            doc={doc}
            selectedIds={selectedIds}
            aliases={effectiveAliases}
            startupActive={scriptingEnabled}
            onBeforeJsRun={() => {
              // A runaway macro can exhaust memory and take the tab down: autosave unsaved edits first.
              if (anyDirtyRef.current) writeAutosaveIfNewer(undefined, true);
            }}
            onRunSuccess={() => recordUsageWorkflowDone('scripting')}
            onLongRunChange={setScriptRunActive}
            lispEnv={currentTab.lispEnv}
            hostHistory={
              currentTab.beditSession
                ? {
                    undoStack: currentTab.beditSession.undoStack,
                    redoStack: currentTab.beditSession.redoStack,
                    undoGroupStarts: currentTab.beditSession.undoGroupStarts,
                    undoMarks: currentTab.beditSession.undoMarks,
                    undoControl: currentTab.beditSession.undoControl,
                    undoAuto: currentTab.beditSession.undoAuto,
                  }
                : {
                    undoStack: currentTab.undoStack,
                    redoStack: currentTab.redoStack,
                    undoGroupStarts: currentTab.undoGroupStarts,
                    undoMarks: currentTab.undoMarks,
                    undoControl: currentTab.undoControl,
                    undoAuto: currentTab.undoAuto,
                  }
            }
            onApplyScriptHistory={applyScriptHistoryResult}
            onUpdateUndoMeta={updateUndoMeta}
            onCommitDoc={(patch, pushUndo = true, opts) =>
              commitDocChange(patch, pushUndo, { undoLabel: 'Run Script', ...opts })
            }
            onLog={appendLogs}
            onRegisterLispCommands={(cmds, nextEnv) => {
              mutateTab((tab) => ({ ...tab, lispCommands: { ...tab.lispCommands, ...cmds }, lispEnv: nextEnv }));
            }}
            onRunHostAction={handleRunHostAction}
            onRunCommand={runCommandByName}
            onSetCurrentLayer={(name) => commitDocChange((d) => layerMakeCurrent(d, name), false)}
            onRevealEntities={handleRevealEntities}
            onOpenHelp={(articleId) => openModal('help', articleId)}
            onClose={closeScriptConsole}
            aiAssist={aiEnabled}
            aiOpenSignal={scriptAiSignal}
          />
        )}

        {aiEnabled && ENABLE_MCP && LOCAL_CHAT && LocalAgentPanel && agentWindowBridge.current && (
          <React.Suspense fallback={null}>
            <LocalAgentPanel hidden={!showAiPanel || legacyChat} lang={uiLang} version={APP_VERSION}
              drawings={fileTabSummaries}
              bridge={agentWindowBridge.current} invoke={getTauriInvoke()!}
              workerDisplay={workerDisplay} canvas={canvasRef} theme={theme} onOpen={() => { setLegacyChat(false); openAiPanel(); }}
              onCancelCommand={activeCommand ? handleCancel : undefined}
              onUndo={() => handleUndo(true)} onClose={() => setShowAiPanel(false)}
              onConnect={() => setShowAgentConnect(true)}
              onLegacy={ENABLE_AI ? () => setLegacyChat(true) : undefined} />
          </React.Suspense>
        )}
        {/* Keep AiAssistantPanel mounted while hidden in AI builds; completely tree-shaken out of v1 builds (ENABLE_AI = false) */}
        {aiEnabled && ENABLE_AI && (
          <AiAssistantPanel
            hidden={!showAiPanel || (LOCAL_CHAT && !legacyChat)}
            activeTabId={currentTab.tabId}
            activeTabRevision={currentTab.editRevision}
            tabCount={tabs.length}
            activeCommitIds={getActiveAgentCommitIds(exportableDoc)}
            doc={exportableDoc}
            selectedIds={currentTab.beditSession ? EMPTY_ID_SET : selectedIds}
            canUndo={canUndo}
            mutationBlockReason={aiMutationBlockReason}
            getTabSnapshot={getAgentTabSnapshot}
            onGetVisibleBBox={getVisibleWorldBBox}
            onApplyDocument={handleApplyAgentDocument}
            onUndo={() => handleUndo(true)}
            onCaptureCanvasSnapshot={() => {
              if (currentTab.beditSession) return null;
              try {
                return canvasRef.current?.toDataURL('image/png') ?? null;
              } catch {
                return null;
              }
            }}
            onLog={appendPassiveLogs}
            onOpenAgentConnect={ENABLE_MCP ? () => setShowAgentConnect(true) : undefined}
            onTestBridgeState={TEST_HOOKS_ENABLED ? updateTestBridgeState : undefined}
            onClose={() => { setShowAiPanel(false); setLegacyChat(false); }}
          />
        )}
      </main>

      {ENABLE_MCP && agentStatus && (
        <div
          className={`agent-activity-bar agent-activity-${agentStatus.state}`}
          role="status"
          aria-live="polite"
          data-testid="agent-activity-bar"
        >
          <span className="agent-activity-dot" aria-hidden="true" />
          <strong>
            {agentStatus.state === 'disconnected'
              ? trBi("AI agent disconnected", "AI-agent afbrudt", uiLang)
              : agentStatus.state === 'working'
                ? trBi("AI agent working", "AI-agent arbejder", uiLang)
                : trBi("AI agent connected", "AI-agent forbundet", uiLang)}
          </strong>
          {agentStatus.layoutWarning && <strong role="alert">{agentStatus.layoutWarning === 'issues'
            ? trBi("Layout issues reported", "Layoutproblemer fundet", uiLang)
            : trBi("Visual review missing", "Visuel kontrol mangler", uiLang)}</strong>}
          <span className="agent-activity-text">{agentStatus.lastAction}</span>
          <button type="button" className="agent-activity-btn" onClick={() => setShowAgentConnect(true)}>
            {trBi("Details", "Detaljer", uiLang)}
          </button>
        </div>
      )}
      {ENABLE_MCP && (aiEnabled || agentStatus) && showAgentConnect && (
        <AgentConnectDialog uiLang={uiLang} agentStatus={agentStatus} onClose={() => setShowAgentConnect(false)} />
      )}

      {/* Interactive Command Line */}
      <CommandBar
        smartDimDockRef={setSmartDimDock}
        units={doc.settings.units}
        actionsRef={cliActions}
        hatchRepair={activeCommand?.name === 'HATCH' && activeCommand.pendingHatchGap
          ? hatchGapAction(activeCommand.pendingHatchGap) : undefined}
        onDraft={onPlacementDraft}
        logs={logs}
        logIds={logIds}
        logReset={logReset}
        activeCommand={activeCommand}
        customAliases={effectiveAliases}
        lispCommands={currentTab.lispCommands}
        uiLang={uiLang}
        showPreviewFeatures={showPreviewFeatures}
        hiddenRibbonTabs={hiddenRibbonTabs}
        aiEnabled={aiEnabled}
        inputRef={cliInputRef}
        historyExpanded={cliHistoryExpanded}
        multipleNotices={!!((errorReportOffer && dialog !== 'feedback') || ((importProgress || recentNewer) && fileNotice))}
        drawingNotice={showAppMessage && appMessage ? (
            <AppMessageNotice
              key={appMessage.id}
              message={appMessage}
              lang={uiLang}
              onNotNow={() => setHiddenAppMessages((prev) => new Set(prev).add(appMessage.id))}
              onDismiss={() => {
                // A failed storage write must not bring back a previously closed message.
                setHiddenAppMessages((prev) => new Set(prev).add(appMessage.id));
                const dismissed = dismissAppMessage(appMessage.id);
                setDismissedAppMessages((prev) => new Set([...prev, ...dismissed]));
                if (readDismissedAppMessages().has(appMessage.id)) {
                  appendLogs(['This message will not be shown again on this device.']);
                } else {
                  appendLogs(['Your choice could not be saved. The message is hidden until the next start.']);
                }
              }}
              onOpenLink={(url) => {
                appendLogs([`Opening in your browser: ${url}`]);
                void openAllowedUpdateUrl(url);
              }}
              restoreFocus={() => cliInputRef.current?.focus()}
            />
        ) : (drawingFailures.length > 0 || unsupportedOpens.length > 0) && (() => {
          const reportFailures = () => {
            const last = failureToReport(drawingFailures, name => drawingFailureSources.current.get(name));
            const source = last && drawingFailureSources.current.get(last.name);
            if (source) setFailedOpenFile(source);
            const da = uiLang === 'da';
            const details = [...new Set(drawingFailures.map(f => technicalDetail(f, uiLang)))].join(', ');
            setFeedbackPrefill(da ? `Fejl ved åbning af fil — ${details}\n\nDet gjorde jeg: `
              : buildErrorReportDescription({ source: 'import', message: details }, uiLang));
            openModal('feedback', 'bug');
          };
          // One card for every file that did not open (F-040, bank-f-047). Behind a dialog it is only hidden, so it
          // comes back as the user left it (N4). Open another file… leaves the card until files are chosen.
          return <FileOpenNotice key={openBatch} refused={unsupportedOpens} failures={drawingFailures} lang={uiLang} hidden={!!dialog}
            close={() => {
              // Closing from the keyboard hands the focus to the command line, not to the page (User Test R1 F-01).
              const fromCard = !!document.activeElement?.closest('[data-testid="file-open-notice"]');
              setRefusedFiles([]);
              setDrawingFailures([]);
              // The note that an earlier card was closed has done its job once this card is closed too (User Test R1).
              const closedNote = closedCardNotice.current;
              setFileNotice(cur => (cur && cur === closedNote ? null : cur));
              if (fromCard) cliInputRef.current?.focus({ preventScroll: true });
            }}
            openAnother={() => openFilesDialogRef.current()}
            report={reportFailures} />;
        })()}
        notice={(importProgress || fileNotice || recentProblem || recentNewer || (errorReportOffer && dialog !== 'feedback')) && (
          <>
            {importProgress && <ImportProgress progress={importProgress} da={uiLang === 'da'}/>}
            {(fileNotice || recentProblem || recentNewer || (errorReportOffer && dialog !== 'feedback')) && (
              <div className="cli-notices">
                {errorReportOffer && dialog !== 'feedback' && (
                  <div
                    className="sw-update-banner error-report-banner"
                    role="alert"
                    data-testid="error-report-banner"
                  >
                    <span className="sw-update-banner__text">
                      {errorReportOfferText(errorReportOffer.source, uiLang)}
                    </span>
                    <div className="sw-update-banner__actions">
                      <button
                        type="button"
                        className="sw-update-banner__btn sw-update-banner__btn--primary"
                        data-testid="error-report-review"
                        onClick={() => {
                          setFeedbackPrefill(buildErrorReportDescription(errorReportOffer, uiLang));
                          setErrorReportOffer(null);
                          openModal('feedback', 'bug');
                        }}
                      >
                        {trUi("Review & send…", uiLang)}
                      </button>
                      <button
                        type="button"
                        className="sw-update-banner__btn"
                        data-testid="error-report-dismiss"
                        onClick={() => setErrorReportOffer(null)}
                      >
                        {trUi("Not now", uiLang)}
                      </button>
                      <button
                        type="button"
                        className="sw-update-banner__btn"
                        data-testid="error-report-suppress"
                        onClick={() => {
                          errorReportGateRef.current.suppressForSession();
                          setErrorReportOffer(null);
                        }}
                      >
                        {trUi("Don't ask again", uiLang)}
                      </button>
                    </div>
                  </div>
                )}
                {recentProblem && (
                  <div className="sw-update-banner" role="alert" data-testid="recent-problem"
                    onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setRecentProblem(null); } }}>
                    <span className="sw-update-banner__text">
                      {trFmt(recentProblem.kind === 'denied'
                        ? 'The browser did not allow Desk2D to read “{name}”.'
                        : '“{name}” was moved or deleted, so Desk2D cannot open it.', { name: recentProblem.entry.name }, uiLang)}
                    </span>
                    {recentProblem.kind === 'denied' && (
                      <button type="button" className="sw-update-banner__btn sw-update-banner__btn--primary" data-testid="recent-problem-retry"
                        onClick={() => void openRecent(recentProblem.entry)}>{trUi('Try again', uiLang)}</button>
                    )}
                    {recentProblem.entry.copy && (
                      <button type="button" className="sw-update-banner__btn" data-testid="recent-problem-copy"
                        onClick={() => {
                          const file = copyFileOf(recentProblem.entry);
                          if (file) void openRecentFile(file, recentProblem.entry, true);
                        }}>
                        {trFmt('Open local copy (saved {time})', { time: recentTimeText(recentProblem.entry.copyAt ?? recentProblem.entry.at, uiLang, Date.now(), true) }, uiLang)}
                      </button>
                    )}
                    <button type="button" className="sw-update-banner__btn" data-testid="recent-problem-find"
                      onClick={() => { setRecentProblem(null); openFilesDialogRef.current(); }}>{trUi('Open Files…', uiLang)}</button>
                    <button type="button" className="sw-update-banner__btn" data-testid="recent-problem-forget"
                      onClick={() => { void removeRecentDrawing(recentProblem.entry.id); setRecentProblem(null); }}>{trUi('Remove from list', uiLang)}</button>
                    <button type="button" className="sw-update-banner__btn" onClick={() => setRecentProblem(null)}>{trUi('Close', uiLang)}</button>
                  </div>
                )}
                {recentNewer && (
                  <div className="sw-update-banner" role="alert" data-testid="recent-newer"
                    onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setRecentNewer(null); } }}>
                    <span className="sw-update-banner__text">
                      {trFmt('A newer “{name}” was saved in Desk2D ({time}). The file you opened is older ({fileTime}).', {
                        name: recentNewer.name,
                        ...recentComparisonTimes(recentNewer.entry.copyAt ?? recentNewer.entry.at, recentNewer.fileTime, uiLang),
                      }, uiLang)}
                    </span>
                    <button type="button" className="sw-update-banner__btn sw-update-banner__btn--primary" data-testid="recent-newer-open"
                      onClick={() => {
                        const file = copyFileOf(recentNewer.entry);
                        if (file) void openRecentFile(file, recentNewer.entry, true, true);
                      }}>{trUi('Open the newer copy', uiLang)}</button>
                    <button type="button" className="sw-update-banner__btn" data-testid="recent-newer-keep"
                      onClick={() => setRecentNewer(null)}>{trUi('Keep this one', uiLang)}</button>
                  </div>
                )}
                {fileNotice && (
                  <div className="sw-update-banner" role="status" aria-live="polite" data-testid="file-notice"
                    ref={fileNoticeRef} key={download?.id}
                    onKeyDown={e => {
                      if (e.key === 'Escape') {
                        e.stopPropagation();
                        if (download) answerDownload(false);
                        else setFileNotice(null);
                      }
                    }}>
                    <span className="sw-update-banner__text">{fileNotice}</span>
                    {fileNotice === pdfSheetUpdate?.notice && pdfSheetUpdate.tabId === currentTab.tabId && doc.layouts.includes(pdfSheetUpdate.before) && (
                      <button type="button" className="sw-update-banner__btn sw-update-banner__btn--primary" data-testid="file-notice-update-layout"
                        onClick={() => {
                          const { before, after } = pdfSheetUpdate;
                          const draft = plotMemoryHandle.recall(before);
                          if (draft) plotMemoryHandle.remember(after, draft.choices);
                          saveLayout(after);
                          setFileNotice(null);
                        }}>{trUi('Update Layout Sheet', uiLang)}</button>
                    )}
                    {fileNotice === editableCopy.current?.notice && editableCopy.current.tabId === currentTab.tabId &&
                      editableCopy.current.formats.map(format => (
                        <button key={format} type="button" className="sw-update-banner__btn" data-testid={'file-notice-save-' + format}
                          onClick={() => {
                            const tab = tabsRef.current.find(t => t.tabId === editableCopy.current?.tabId);
                            setFileNotice(null);
                            if (tab) void handleSaveProject(undefined, false, format, tab);
                          }}>{tUi(format === 'f2d' ? 'dwgLowered.saveF2d' : 'dwgLowered.saveDxf', uiLang)}</button>
                      ))}
                    {fileNotice === nestSheetsNotice.current?.notice && nestSheetsNotice.current.tabId === currentTab.tabId && (
                      <button type="button" className="sw-update-banner__btn sw-update-banner__btn--primary" data-testid="file-notice-nest-sheets"
                        onClick={() => {
                          setFileNotice(null);
                          void exportNestSheetsDxf();
                        }}>{nestExportSheetsLabel(uiLang)}</button>
                    )}
                    {fileNotice === nestSheetsNotice.current?.notice && nestSheetsNotice.current.tabId === currentTab.tabId && nestSheetsNotice.current.replaced && (
                      <button type="button" className="sw-update-banner__btn" data-testid="file-notice-nest-undo"
                        onClick={() => {
                          nestSheetsNotice.current = null;
                          setFileNotice(null);
                          handleUndo();
                        }}>{trUi('Undo', uiLang, 'nestPrior')}</button>
                    )}
                    {fileNotice === staleKerfNotice.current?.notice && staleKerfNotice.current.tabId === currentTab.tabId && (
                      <button type="button" className="sw-update-banner__btn sw-update-banner__btn--primary" data-testid="file-notice-refresh-kerf"
                        onClick={() => {
                          staleKerfNotice.current = null;
                          setFileNotice(null);
                          let made: KerfRefreshResult | null = null;
                          commitDocChange((d) => {
                            made = refreshStaleKerfToolpaths(d, nestSheetsStaleKerf(d));
                            return made.doc;
                          }, true, {
                            onOutcome: (applied) => {
                              if (applied && made) appendLogs([staleKerfRefreshedLog(made)]);
                            },
                          });
                        }}>{staleKerfRefreshLabel(uiLang)}</button>
                    )}
                    {fileNotice === unitStyleNoticeRef.current?.notice && unitStyleNoticeRef.current.tabId === currentTab.tabId &&
                      unitStyleNoticeRef.current.units === currentTab.doc.settings.units && (
                      <button type="button" className="sw-update-banner__btn sw-update-banner__btn--primary" data-testid="file-notice-adapt-unit-sizes"
                        onClick={() => {
                          const shown = unitStyleNoticeRef.current;
                          if (!shown || shown.tabId !== currentTabIdRef.current || shown.units !== liveDocRef.current.settings.units) return;
                          const target = shown.units;
                          unitStyleNoticeRef.current = null;
                          setFileNotice(null);
                          commitDocChange((d) => matchUnitNotice(d, shown.from, target), true, { undoLabel: 'Units & Styles' });
                          appendLogs([trFmt('UNITS: Matched dimension style, text height and grid to {units}.', { units: target }, uiLang)]);
                        }}>{trFmt('Match sizes to {units}', { units: unitStyleNoticeRef.current.units }, uiLang)}</button>
                    )}
                    {fileNotice === calibrateNoticeRef.current?.notice && calibrateNoticeRef.current.tabId === currentTab.tabId && (
                      <button type="button" className="sw-update-banner__btn sw-update-banner__btn--primary" data-testid="file-notice-calibrate"
                        onClick={() => {
                          const shown = calibrateNoticeRef.current;
                          calibrateNoticeRef.current = null;
                          setFileNotice(null);
                          if (!shown) return;
                          // Calibrate what was imported or attached: the whole imported drawing, or the one underlay.
                          const live = new Set(doc.entities.map((e) => e.id));
                          const ids = shown.ids ? shown.ids.filter((id) => live.has(id)) : [...live];
                          setSelectedIds(new Set(ids));
                          runCommandByName('CALIBRATE', false, new Set(ids));
                        }}>{trUi('Calibrate Scale…', uiLang)}</button>
                    )}
                    {fileNotice === newLayerNotice.current?.notice && newLayerNotice.current.tabId === currentTab.tabId && (
                      <button type="button" className="sw-update-banner__btn sw-update-banner__btn--primary" data-testid="file-notice-make-layer-current"
                        onClick={() => {
                          const name = newLayerNotice.current?.layer;
                          newLayerNotice.current = null;
                          setFileNotice(null);
                          if (!name) return;
                          commitDocChange((d) => layerMakeCurrent(d, name), false);
                          appendLogs([`Current layer set to "${name}".`]);
                        }}>{trFmt('Make current', {}, uiLang)}</button>
                    )}
                    {fileNotice === nothingToPrintNotice.current && (
                      <button type="button" className="sw-update-banner__btn sw-update-banner__btn--primary" data-testid="file-notice-open-layers"
                        onClick={() => {
                          setFileNotice(null);
                          openLayersPanel();
                        }}>{openLayersLabel(uiLang)}</button>
                    )}
                    {fileNotice === pasteOpenNoticeRef.current && (
                      <button type="button" className="sw-update-banner__btn sw-update-banner__btn--primary" data-testid="paste-open-file"
                        onClick={() => {
                          setFileNotice(null);
                          openFilesDialogRef.current();
                        }}>{trBi("Open file…", "Åbn fil…", uiLang)}</button>
                    )}
                    {fileNotice === duplicateOpenRef.current?.notice && duplicateOpenRef.current.tabId === currentTab.tabId && (
                      <button type="button" className="sw-update-banner__btn" data-testid="file-notice-open-copy"
                        onClick={() => {
                          const again = duplicateOpenRef.current;
                          duplicateOpenRef.current = null;
                          setFileNotice(null);
                          if (again) {
                            startNewOpenRef.current();
                            void loadImportedFileRef.current(again.file, again.origin, true);
                          }
                        }}>{tUi('openDuplicate.openCopy', uiLang)}</button>
                    )}
                    {fileNotice === copyRequiredNotice && copyRequiredTab.current === currentTab.tabId && (
                      <button type="button" className="sw-update-banner__btn" onClick={() => {
                        setFileNotice(null);
                        handleOpenSaveAs();
                      }}>{trBi("Save As…", "Gem som…", uiLang)}</button>
                    )}
                    {fileNotice === updatedNotice && (
                      <button type="button" className="sw-update-banner__btn" data-testid="update-whats-new"
                        onClick={() => void openAllowedUpdateUrl(uiLang === 'da' ? DESK2D_CHANGELOG_URL_DA : DESK2D_CHANGELOG_URL_EN)}>
                        {trBi("What’s new", "Se nyheder", uiLang)}
                      </button>
                    )}
                    {verifyingDownload && (
                      <button type="button" ref={verifyButton} className="sw-update-banner__btn sw-update-banner__btn--primary" data-testid="file-notice-download-verified"
                        onClick={() => answerDownload(true)}>{trBi("Download verified", "Filen er hentet", uiLang)}</button>
                    )}
                    <button type="button" className="sw-update-banner__btn" onClick={() => download ? answerDownload(false) : setFileNotice(null)}>
                      {verifyingDownload ? trUi('Not yet', uiLang, 'download') : 'OK'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </>
        )}
        onToggleHistory={() => setCliHistoryExpanded((v) => !v)}
        onClearLogs={clearLogs}
        onSubmit={handleTypedCliSubmit}
        commaMode={commandComma}
        onOptionClick={(kw) => { spaceWholeRef.current = null; handleCliSubmit(kw); }}
        onEscape={handleEscapeKey}
        onCancelCommand={handleCancel}
      />

      {/* Status Bar */}
      <StatusBar
        onShowAllLayers={showAllLayers}
        doc={doc}
        showPreviewFeatures={showPreviewFeatures}
        commandStartSeq={commandStartSeq}
        subscribeCursorWorld={subscribeCursorWorld}
        selectedCount={selectedIds.size}
        activeZoom={activePaneZoom}
        onUpdateSettings={(patch) => {
          if (patch.isometricSnap === false && activeCommand?.name === 'ELLIPSE' && activeCommand.mode?.startsWith('ISO')) {
            updateSettings({ isometricSnap: true, isoplane: 'top' });
            return;
          }
          if ('osnapEnabled' in patch) showAcademyFilmForButtonRef.current('OSNAP');
          const toggleLogs = draftingToggleLogLines(doc.settings, patch);
          updateSettings(patch);
          if (toggleLogs.length) appendLogs(toggleLogs);
        }}
        onUpdateOsnap={updateOsnap}
        onRunCommand={runCommandByName}
        onSwitchSpace={switchSpace}
        onAddSheet={() => {
          if (currentTab.beditSession) { appendLogs([finishBlockBeforeLayout]); return; }
          clearAllCommands();
          setSelectedIds(new Set());
          const sheet = newPaperSheet(doc, uiLang, { withViewport: true });
          commitDocChange(d => addPaperSheet(d, sheet), true);
        }}
        onSheetAction={(id, to) => {
          if (currentTab.beditSession) {
            appendLogs([finishBlockBeforeLayout]);
            return;
          }
          clearAllCommands();
          if (to === undefined) setSelectedIds(new Set());
          commitDocChange(d => to === undefined ? copySheet(d, id) : moveSheet(d, id, to), true);
        }}
        onOpenUnits={() => openModal('units', 'drawingUnits')}
        uiLang={uiLang}
        onToggleLanguage={handleToggleLanguage}
        onSelectLanguage={handleSelectLanguage}
        onResetUcs={() => {
          const isCustom =
            Math.abs(doc.ucs.origin.x) > 1e-6 ||
            Math.abs(doc.ucs.origin.y) > 1e-6 ||
            Math.abs(doc.ucs.rotation) > 1e-6;
          if (isCustom) {
            commitDocChange((d) => ({ ...d, ucs: { origin: { x: 0, y: 0 }, rotation: 0 } }), true, { undoLabel: '2D UCS' });
            appendLogs(['UCS reset to World Coordinate System (WCS).']);
          } else {
            runCommandByName('UCS');
          }
        }}
        onZoomExtents={handleZoomExtents}
      />

      {/* Discreet Web-Only Desktop App Nudge Toast (never steals focus or blocks canvas/dialogs) */}
      {/* One floating card at a time, in one shared place above the command line and its notices. */}
      {desktopNudgeVisible && desktopNudgeShown && desktopNudgeRef.current && (
        <FloatingCardSlot key="desktop-nudge">
          <DesktopAppNudge
            platform={desktopNudgeRef.current.getState().platform}
            uiLang={uiLang}
            onDismiss={handleDismissDesktopNudge}
          />
        </FloatingCardSlot>
      )}

      {resultFeedbackVisible && !desktopNudgeVisible && (
        <FloatingCardSlot key="result-feedback">
          <ResultFeedbackPrompt uiLang={uiLang} onClose={handleCloseResultFeedback} />
        </FloatingCardSlot>
      )}

      {/* Modal Dialogs */}
      <PanelUndoContext.Provider value={modalUndo}>
      <Dialogs
        dialog={dialog}
        dialogTab={dialogTab}
        startup={defaults}
        onSaveStartup={confirmWelcome}
        doc={doc}
        otherDocs={tabs.filter((_, i) => i !== safeIdx).map((t) => (t.beditSession ? t.beditSession.savedDoc : t.doc))}
        currentTabIndex={safeIdx}
        otherTabIds={tabs.filter((_, i) => i !== safeIdx).map((t) => t.tabId)}
        compareFacts={dialog === 'compare' ? { current: compareFileFacts(currentTab), others: tabs.filter((_, i) => i !== safeIdx).map(compareFileFacts) } : undefined}
        previousCompare={dialog === 'compare' && dialogTab === 'retry' ? currentTab.compareSession ?? undefined : undefined}
        compareOpened={compareOpened}
        selectedIds={selectedIds}
        cursorWorld={cursorWorldRef.current}
        feedbackInitialDescription={feedbackPrefill}
        onReportUpdate={(description) => {
          setFeedbackPrefill(description);
          openModal('feedback', 'update-report');
        }}
        onClose={() => {
          if (dialog === 'block') setBlockCreateDraft(null);
          if (dialog === 'mtext') {
            setMtextDraft(null);
            clearDialogDraft('MTEXT');
          }
          if (dialog === 'feedback') setFeedbackPrefill('');
          setDialog(null);
          setDialogTab(undefined);
        }}
        onSaveReview={saveReviewPage}
        onExportPdf={handleExportPdfWithNestChoice}
        pendingPlotWindow={pendingPlotWindow?.tabId === currentTab.tabId ? pendingPlotWindow.box : null}
        onConsumePendingPlotWindow={() => setPendingPlotWindow(null)}
        onStartPlotWindowPick={(returnDialogTab?: string) => {
          plotWindowReturnRef.current = {
            tabId: currentTab.tabId,
            returnSpace: doc.activeSpace,
            returnDialogTab,
          };
          if (doc.activeSpace !== 'model') {
            commitDocChange((d) => ({ ...d, activeSpace: 'model' }), false);
          }
          const prompt = trUi('PLOT WINDOW: Click first corner of the area to plot (Esc to cancel):', uiLang);
          setActiveCommand({
            name: 'UX_PICK',
            mode: 'plot-window',
            step: 0,
            points: [],
            options: [],
            prompt,
          });
          appendLogs([prompt]);
        }}
        onEnterBedit={handleEnterBedit}
        onStartCommandState={(state) => {
          pendingWorkflowDoneRef.current = null;
          // Never silently switch to Model Space when "Insert a Copy" is clicked from a layout sheet.
          if (state.name === 'PLACEBLOCK' && doc.activeSpace !== 'model' && !runsOnSheet(doc, 'PLACEBLOCK')) {
            rejectModelCommandInPaperSpace('INSERT');
            return;
          }
          setActiveCommand(state);
          appendLogs([state.prompt]);
        }}
        onWBlockExport={handleExportWBlock}
        activeBeditBlock={currentTab.beditSession?.blockName ?? null}
        hasDrawingVersions={Boolean(getTauriInvoke())}
        hasAutosave={hasAutosave}
        onCommitDoc={(patch, pushUndo = true, opts) => {
          const fallback = defaultDialogUndoLabel(dialog, dialogTab);
          commitDocChange(patch, pushUndo, fallback ? { undoLabel: fallback, ...opts } : opts);
        }}
        onUndo={handleUndo}
        onLog={appendLogs}
        onRunCommand={(cmd) => {
          if (dialog === 'plot' && cmd === 'PUBLISH') publishFromPlotRef.current = true;
          runCommandByName(cmd, false, undefined, dialog === 'help' ? 'help' : 'menu');
        }}
        onAttachXrefFile={() => {
          reloadXrefTargetIdRef.current = null;
          xrefInputRef.current?.click();
        }}
        onReloadXrefFile={(xrefId) => {
          reloadXrefTargetIdRef.current = xrefId;
          xrefInputRef.current?.click();
        }}
        onReloadAllXrefs={() => {
          reloadXrefTargetIdRef.current = RELOAD_ALL_XREFS;
          if (xrefInputRef.current) xrefInputRef.current.multiple = true;
          xrefInputRef.current?.click();
        }}
        lispEnv={currentTab.lispEnv}
        userAliases={userAliases}
        userAliasesActive={scriptingEnabled}
        onSetUserAliases={setUserAliases}
        lispCommands={currentTab.lispCommands}
        undoStack={currentTab.beditSession ? currentTab.beditSession.undoStack : currentTab.undoStack}
        redoStack={currentTab.beditSession ? currentTab.beditSession.redoStack : currentTab.redoStack}
        hostHistory={
          currentTab.beditSession
            ? {
                undoStack: currentTab.beditSession.undoStack,
                redoStack: currentTab.beditSession.redoStack,
                undoGroupStarts: currentTab.beditSession.undoGroupStarts,
                undoMarks: currentTab.beditSession.undoMarks,
                undoControl: currentTab.beditSession.undoControl,
                undoAuto: currentTab.beditSession.undoAuto,
              }
            : {
                undoStack: currentTab.undoStack,
                redoStack: currentTab.redoStack,
                undoGroupStarts: currentTab.undoGroupStarts,
                undoMarks: currentTab.undoMarks,
                undoControl: currentTab.undoControl,
                undoAuto: currentTab.undoAuto,
              }
        }
        onApplyScriptHistory={applyScriptHistoryResult}
        onUpdateUndoMeta={updateUndoMeta}
        exportDoc={exportableDoc}
        theme={theme}
        activeCommandName={activeCommand?.name ?? null}
        lastHatchId={activeCommand?.name === 'HATCH' ? activeCommand.lastHatchId ?? null : null}
        lastOpenedSourceFile={currentTab.openedSourceFile ?? null}
        activeTabFileName={activeTabFileName}
        failedOpenFile={failedOpenFile}
        onFailedOpenReported={() => setFailedOpenFile(null)}
        onCaptureCanvasPng={() => canvasRef.current?.toDataURL('image/png') ?? null}
        onOpenFeedback={(mode) => openModal('feedback', mode ?? 'bug')}
        onRegisterLispCommands={(cmds, nextEnv) => {
          mutateTab((tab) => ({
            ...tab,
            lispCommands: { ...tab.lispCommands, ...cmds },
            lispEnv: nextEnv,
          }));
        }}
        onSetCompareOverlay={(ov) => mutateTab((tab) => ({ ...tab, compareOverlay: ov, ...(ov ? {} : { compareSession: null }) }))}
        onSetCompareSession={(session) => {
          if (session) recordUsageWorkflowDone('compare');
          mutateTab((tab) => ({ ...tab, compareSession: session, compareOverlay: compareSessionOverlay(session) }));
        }}
        onStartPlaceTable={(table, label) => {
          if (doc.activeSpace !== 'model') {
            appendLogs(['PLACETABLE: Switch to Model Space before placing a table.']);
            return;
          }
          const nextCmd = createPlaceTableCommandState(table, label);
          if (dialog === 'extract') {
            pendingWorkflowDoneRef.current = { cmdName: nextCmd.name, workflowId: 'extract' };
          }
          setActiveCommand(nextCmd);
          appendLogs([nextCmd.prompt]);
        }}
        onZoomWindow={handleZoomWindow}
        onStartDialogPick={(dlg) => {
          if (doc.activeSpace !== 'model') {
            appendLogs(['Switch to Model Space before picking objects.']);
            return;
          }
          const nextCmd = createDialogPickCommandState(dlg);
          setSelectedIds(new Set());
          setActiveCommand(nextCmd);
          appendLogs([nextCmd.prompt]);
        }}
        onDownloadBlob={(blob, filename) =>
          downloadBlobWithUsage(blob, filename, filename, resolveDialogDownloadWorkflow(dialog, filename, publishFromPlotRef.current))
        }
        onConfirmArrayCopy={confirmArrayCopy}
        onRunHostAction={handleRunHostAction}
        onSaveLayout={saveLayout}
        onApplyRectArray={(rows, cols, rowSp, colSp) => commitArrayCreation({ kind: 'rect', rows, cols, rowSp, colSp })}
        onApplyPolarArray={(center, count, fillDeg, rotateItems) => commitArrayCreation({ kind: 'polar', center, count, fillDeg, rotateItems })}
        onUpdateArray={(arrayId, patch) => {
          const check = updateAssociativeArray(doc, arrayId, patch);
          if (check.itemCount === 0) {
            appendLogs(['ARRAYEDIT: The array no longer exists.']);
            return;
          }
          if (check.error) {
            appendLogs([`ARRAYEDIT: ${check.error}`]);
            return;
          }
          commitDocChange((d) => updateAssociativeArray(d, arrayId, patch).doc, true, { undoLabel: `Edit Array (${check.itemCount} items)` });
          appendLogs(arrayEditLogs(check));
        }}
        onApplyPathArray={(pathEntityId, mode, value, align) => commitArrayCreation({ kind: 'path', pathEntityId, mode, value, align })}
        onCreateBlock={(typedName, description, dialogBase, convertSelection, allowRedefine = false) => {
          // The dialog's base point is in the current UCS; the definition holds the objects in the UCS axes and the
          // copy that replaces them turns with the UCS, as in AutoCAD LT (tekst-i-drejet-ucs-01).
          const basePoint = dialogPointToWorld(dialogBase, doc.ucs);
          // Keep the name as typed; a name that exists in another letter case is that block (redefine, never a twin).
          const name = findTableName(Object.keys(doc.blocks), typedName) ?? typedName.trim();
          if (doc.activeTraceId) {
            appendLogs(['TRACE mode active: exit Trace before creating or redefining blocks (BLOCK).']);
            return;
          }
          const src = doc.entities.filter((e) => selectedIds.has(e.id));
          if (src.length === 0) return;
          if (src.some(e => e.isoLinkId)) {
            const note = isoLinkText('blockNeedsBreak');
            appendLogs([note]);
            setFileNotice(commandHistoryLine(note, uiLang));
            return;
          }
          const fields = currentTab.beditSession?.fields;
          if (fields && src.some(e => fields.has(e.id) || (e.type === 'text' && e.blockEditorFieldSourceId))) {
            appendLogs(['BLOCK: Select geometry without block fields. Use Add Field to define a field for the new block.']);
            return;
          }
          if (currentTab.beditSession && name === currentTab.beditSession.blockName) {
            appendLogs([`BLOCK: Cannot redefine "${name}" while editing it in BEDIT (circular reference).`]);
            return;
          }
          if (wouldCreateBlockCycle(doc.blocks, name, src)) {
            appendLogs([`BLOCK: Cannot define "${name}" because selected objects already reference "${name}" (circular block reference).`]);
            return;
          }
          const finishCreateBlock = () => {
            // Fields placed before the block (free ATTDEF) become the block's fields (insert-feltvaerdier-01). In a
            // rotated UCS the objects and fields are first turned into the UCS axes (tekst-i-drejet-ucs-01).
            const { geometry, attDefs } = splitBlockSource(blockEntitiesInUcs(src, basePoint, doc.ucs), basePoint, doc);
            const blockEnts = cloneEntitySetWithRemap(geometry, (e) => cloneEntity(e, false));
            const blockDef = {
              name,
              description,
              basePoint,
              entities: blockEnts,
              ...(attDefs.length ? { attDefs } : {}),
            };
            const values = newCopyValues(blockDef);
            const rmIds = new Set(src.map((e) => e.id));
            // The objects become one insert, so their rules go (Ctrl+Z gives them back): say how many.
            const rulesGone = convertSelection ? countRulesUsing(doc, rmIds) : 0;
            const ins: CadEntity = {
              ...makeBaseProps(doc),
              type: 'insert',
              blockName: name,
              position: basePoint,
              scaleX: 1,
              scaleY: 1,
              rotation: ucsRotation(doc.ucs),
              ...(values ? { attributes: values } : {}),
            };
            commitDocChange(
              (d) => ({
                ...d,
                blocks: { ...d.blocks, [name]: blockDef },
                entities: convertSelection
                  ? [...d.entities.filter((e) => !rmIds.has(e.id)), ins]
                  : d.entities,
              }),
              true,
              {
                undoLabel: `Create Block "${name}"`,
                onOutcome: (applied, rejected, finalDoc) => {
                  if (!applied || rejected) return;
                  recordUsageWorkflowDone('block');
                  // mine-blokke-valg-01: the new block can go to My Blocks with one click, without a dialog.
                  publishOutcome({
                    cmd: 'BLOCK',
                    summary: historyLine('BLOCK: "{name}" is ready. Save it to My Blocks to use it in other drawings too.', { name }),
                    tone: 'success',
                    changedIds: convertSelection ? [ins.id] : undefined,
                    extraAction: {
                      label: trUi('Save to My Blocks', uiLang, 'myblocks'),
                      labelForLang: (lang) => trUi('Save to My Blocks', lang, 'myblocks'),
                      tone: 'primary',
                      testId: 'outcome-save-my-blocks-btn',
                      onClick: () => saveBlockToMyBlocks(name),
                    },
                  }, finalDoc ?? doc);
                },
              },
            );
            if (convertSelection) setSelectedIds(new Set([ins.id]));
            setBlockCreateDraft(null);
            appendLogs([
              `BLOCK "${name}" defined (${geometry.length} ${geometry.length === 1 ? 'entity' : 'entities'}).`,
              ...(attDefs.length === 1
                ? ['BLOCK: 1 field placed before the block became its field. INSERT asks for its value.']
                : attDefs.length > 1
                  ? [`BLOCK: ${attDefs.length} fields placed before the block became its fields. INSERT asks for their values.`]
                  : []),
              ...rulesRemovedLogs('BLOCK', rulesGone),
            ]);
          };
          if (doc.blocks[name] && !allowRedefine) {
            setConfirmRequest({
              title: trFmt("Redefine block \"{v0}\"?", { v0: name }, uiLang),
              message:
                trFmt("Block \"{v0}\" already exists. Update all existing insertions with the new definition?", { v0: name }, uiLang),
              confirmLabel: trBi("Redefine Block", "Omdefinér blok", uiLang),
              confirmTone: 'primary',
              cancelLabel: trBi("Cancel", "Annullér", uiLang),
              onConfirm: finishCreateBlock,
              onCancel: () => appendLogs([`BLOCK: Cancelled redefinition of existing block "${name}".`]),
            });
            return;
          }
          finishCreateBlock();
        }}
        onInsertBlock={(name, pos, scaleX, scaleY, rotDeg, fieldValues) => {
          // papirrum-skriv: on a sheet the block goes on that sheet, in paper mm; the model is not changed.
          const sheet = doc.activeSpace !== 'model' ? paperSpaceView(doc) : null;
          if (doc.activeSpace !== 'model' && !sheet) {
            appendLogs(['INSERT: Switch to Model Space before inserting blocks.']);
            return;
          }
          const target = sheet ?? doc;
          if (
            currentTab.beditSession &&
            blockReferencesTarget(doc.blocks, name, currentTab.beditSession.blockName)
          ) {
            appendLogs([
              `INSERT: Cannot insert block "${name}" inside "${currentTab.beditSession.blockName}" (circular block reference).`,
            ]);
            return;
          }
          const blockDef = doc.blocks[name];
          const attributes = fieldValues ? newCopyValues(blockDef, fieldValues) : attributeDefaultValues(blockDef?.attDefs);
          const ins: CadEntity = {
            ...makeBaseProps(target),
            type: 'insert',
            blockName: name,
            // The dialog's position and rotation are in the current UCS (tekst-i-drejet-ucs-01); a sheet's is the paper.
            position: dialogPointToWorld(pos, target.ucs),
            scaleX,
            scaleY,
            rotation: dialogRotationToWorld(rotDeg, target.ucs),
            ...(attributes ? { attributes } : {}),
          };
          const addCopy = (d: CadDocument): CadDocument => ({ ...d, entities: [...d.entities, ins] });
          commitDocChange(sheet ? paperPatch(doc.activeSpace, addCopy) : addCopy, true, {
            undoLabel: 'Insert Block',
            onOutcome: (applied, rejected) => {
              if (applied && !rejected) recordUsageWorkflowDone('insert');
            },
          });
          setSelectedIds(new Set([ins.id]));
          appendLogs([`INSERT: Placed block "${name}" at (${pos.x}, ${pos.y}).`]);
        }}
        onStartPlaceBlock={(name, scaleX, scaleY, rotDeg, fieldEntry) => {
          if (doc.activeSpace !== 'model' && !runsOnSheet(doc, 'PLACEBLOCK')) {
            appendLogs(['INSERT: Switch to Model Space before placing blocks on canvas.']);
            return;
          }
          if (
            currentTab.beditSession &&
            blockReferencesTarget(doc.blocks, name, currentTab.beditSession.blockName)
          ) {
            appendLogs([
              `INSERT: Cannot insert block "${name}" inside "${currentTab.beditSession.blockName}" (circular block reference).`,
            ]);
            return;
          }
          pendingWorkflowDoneRef.current = { cmdName: 'PLACEBLOCK', workflowId: 'insert' };
          if (fieldEntry) writeAskEachCopy(fieldEntry.ask);
          setActiveCommand(createPlaceBlockCommandState(name, scaleX, scaleY, rotDeg, undefined, fieldEntry));
          appendLogs([`PLACEBLOCK: Click on the canvas to place "${name}" (R rotate 90° · F flip · Esc/Enter done).`]);
        }}
        onStartPlaceSymbol={(block, displayName, scale, rotDeg) => {
          handleStartPlaceSymbol(block, displayName, scale, rotDeg, 'palettes');
        }}
        onReadBlockFile={readBlockSourceFile}
        onFetchBlocks={fetchBlocksFromFile}
        onStartPlaceMyBlock={(entryId, scaleX, scaleY, rotDeg) => {
          const entry = currentMyBlocks().find((e) => e.id === entryId);
          const unit = entry ? symbolUnitScale(entry.unit, doc.settings.units) : 1;
          handleStartPlaceMyBlock(entryId, scaleX * unit, scaleY * unit, rotDeg, 'insert');
        }}
        selectedConstraintId={canvasSelectedConstraintId}
        onFocusConstraint={(id: string) => setConstraintFocusRequest({ id, nonce: Date.now() })}
        onPickUnfold={(prompt) => {
          const pick = createVerbFirstPickState('UNFOLD', 'profile').nextState!;
          setSelectedIds(new Set());
          setActiveCommand({ ...pick, prompt, options: [] });
          setDialog(null);
        }}
        onStartPlaceEntities={handleStartPlaceEntities}
        onStartSectionStylePick={handleStartSectionStylePick}
        onStartSuperHatchFill={(opts, pending) => {
          setDialog(null);
          setDialogTab(undefined);
          const st = createSuperHatchFillState(doc, opts, pending);
          pendingWorkflowDoneRef.current = { cmdName: st.name, workflowId: 'superhatch' };
          setActiveCommand(st);
          appendLogs([st.prompt]);
        }}
        onStartSuperHatchPickItem={() => {
          setDialog(null);
          setDialogTab(undefined);
          const st = createSuperHatchItemPickState();
          setActiveCommand(st);
          appendLogs([st.prompt]);
        }}
        onSuperHatchFillSelected={(opts, pending, areas) => {
          setDialog(null);
          setDialogTab(undefined);
          const patches: ((d: CadDocument) => CadDocument)[] = [];
          const logs: string[] = [];
          let work = doc;
          // One fill per area (outer shape + the selected shapes inside it as holes), as counted in the dialog.
          for (const loops of areas) {
            const res = applySuperHatchFill(work, loops, opts, pending);
            logs.push(...(res.logs ?? []));
            if (res.docPatch) {
              patches.push(res.docPatch);
              work = res.docPatch(work);
            }
          }
          if (patches.length > 0) {
            commitDocChange((d) => patches.reduce((acc, patch) => patch(acc), d), true, {
              undoLabel: 'SuperHatch',
              onOutcome: (applied, rejected) => {
                if (applied && !rejected) recordUsageWorkflowDone('superhatch');
              },
            });
          }
          setSelectedIds(new Set());
          appendLogs(logs);
        }}
        onStartConstrainPick={(spec: InteractiveConstraintPickSpec, preselectedIds?: readonly string[]) => {
          if (doc.activeSpace !== 'model') {
            appendLogs([paramMsg('pickNeedsModel', undefined, uiLang)]);
            return;
          }
          if (doc.activeTraceId) {
            appendLogs([paramMsg('traceBlocked', { cmd: 'CONSTRAINT' }, uiLang)]);
            return;
          }
          if (currentTab.beditSession) {
            appendLogs([paramMsg('pickInBedit', { name: currentTab.beditSession.blockName }, uiLang)]);
            return;
          }
          const nextCmd = createConstrainPickCommandState(spec, preselectedIds);
          setActiveCommand(nextCmd);
          appendLogs([nextCmd.prompt]);
        }}
        onStartBlockPick={(draft?: BlockCreateDraft) => {
          if (doc.activeSpace !== 'model') {
            appendLogs(['BLOCK: Switch to Model Space before selecting objects for a block.']);
            return;
          }
          setBlockCreateDraft(draft ?? null);
          const nextCmd = createBlockPickCommandState();
          setActiveCommand(nextCmd);
          appendLogs([nextCmd.prompt]);
        }}
        onStartBlockPickBase={(draft: BlockCreateDraft) => {
          setBlockCreateDraft(draft);
          setActiveCommand({
            name: 'UX_PICK',
            mode: 'block-base',
            step: 0,
            points: [],
            options: [],
            // A typed @dx,dy counts from the base point in the dialog.
            ...(Number.isFinite(draft.bx) && Number.isFinite(draft.by) ? { basePoint: { x: draft.bx, y: draft.by } } : {}),
            prompt: trBi("BLOCK: Click base point on canvas (OSNAP active · Esc to cancel):", "BLOCK: Klik basispunkt på tegningen (OSNAP aktiv · Esc fortryd):", uiLang),
          });
        }}
        blockCreateDraft={blockCreateDraft}
        mtextDraft={mtextDraft}
        onStartMTextPickPoint={(draft: MTextDraft) => {
          if (doc.activeSpace !== 'model' && !activePaperLayout(doc)) {
            setMtextDraft(draft);
            stashDialogDraft('MTEXT', draft);
            rejectModelCommandInPaperSpace('MTEXT');
            return;
          }
          setMtextDraft(draft);
          setActiveCommand({
            name: 'UX_PICK',
            mode: 'mtext-point',
            step: 0,
            points: [],
            options: [],
            ...(Number.isFinite(draft.px) && Number.isFinite(draft.py)
              ? { basePoint: dialogPointToWorld({ x: draft.px, y: draft.py }, doc.activeSpace === 'model' ? doc.ucs : undefined) }
              : {}),
            prompt: trBi("MTEXT: Click placement point on canvas (OSNAP active · Esc to cancel):", "MTEXT: Klik placeringspunkt på tegningen (OSNAP aktiv · Esc fortryd):", uiLang),
          });
          setTimeout(() => {
            if (!document.querySelector('.modal-card')) {
              cliInputRef.current?.focus({ preventScroll: true });
            }
          }, 0);
        }}
        plotMemory={plotMemoryHandle}
        onOpenPreExportCheck={(focusKey, fromPlot, returnSourceId) => {
          plotReturnSourceRef.current = fromPlot && returnSourceId ? { tabId: currentTab.tabId, sourceId: returnSourceId } : null;
          openToolPanel('preflight', fromPlot ? `plot:${focusKey ?? ''}` : undefined);
        }}
        onJumpToTableError={(hit) => {
          handleFocusTableCell(hit.entityId, hit.row, hit.col, hit.space, true);
        }}
        onOpenPlotStylesFromPlot={(sourceId) => {
          openModal('styles', `ctb:plot:${sourceId}`);
        }}
        onReturnToPlot={(sourceId) => {
          openModal('plot', `source:${sourceId}`);
        }}
        onOpenSymbolLibrary={() => runCommandByName('TOOLPALETTES')}
        onOpenStandardParts={(kind) => openModal('v5Studio', kind ? `stdpart:${kind}` : 'stdpart')}
        onOpenCreateBlock={() => runCommandByName('BLOCK')}
        onUpdateBlock={(oldName: string, nextBlock: BlockDefinition) => {
          if (doc.activeTraceId) {
            appendLogs(['TRACE mode active: exit Trace before modifying block definitions (BEDIT).']);
            return;
          }
          if (oldName !== nextBlock.name && Object.keys(doc.blocks).some((n) => n !== oldName && sameTableName(n, nextBlock.name))) {
            appendLogs([`BEDIT: Block "${nextBlock.name}" already exists. Choose a unique name to avoid overwriting it.`]);
            return;
          }
          if (wouldCreateBlockCycle(doc.blocks, nextBlock.name, nextBlock.entities)) {
            appendLogs([`BEDIT: Cannot save "${nextBlock.name}" because it contains a circular block reference.`]);
            return;
          }
          const remapInsert = (e: CadEntity): CadEntity =>
            e.type === 'insert' && e.blockName === oldName ? { ...e, blockName: nextBlock.name } : e;
          commitDocChange((d) => {
            const nextBlocks: typeof d.blocks = {};
            for (const [bName, bDef] of Object.entries(d.blocks)) {
              if (bName === oldName && oldName !== nextBlock.name) continue;
              nextBlocks[bName] =
                oldName !== nextBlock.name
                  ? { ...bDef, entities: bDef.entities.map(remapInsert) }
                  : bDef;
            }
            const prevDef = d.blocks[oldName];
            const remappedSelfEnts =
              oldName !== nextBlock.name ? nextBlock.entities.map(remapInsert) : nextBlock.entities;
            const remappedSelfDyn =
              prevDef && nextBlock.dynamicParams
                ? remapDynamicVisibilityIndices(prevDef.entities, remappedSelfEnts, nextBlock.dynamicParams)
                : nextBlock.dynamicParams;
            nextBlocks[nextBlock.name] = {
              ...nextBlock,
              entities: remappedSelfEnts,
              ...(remappedSelfDyn ? { dynamicParams: remappedSelfDyn } : {}),
            };
            const nextEntities = oldName !== nextBlock.name ? d.entities.map(remapInsert) : d.entities;
            const nextLayouts =
              oldName !== nextBlock.name
                ? d.layouts.map((l) =>
                    l.paperEntities ? { ...l, paperEntities: l.paperEntities.map(remapInsert) } : l,
                  )
                : d.layouts;
            const nextTraces =
              oldName !== nextBlock.name && d.traces
                ? d.traces.map((t) => ({ ...t, entities: t.entities.map(remapInsert) }))
                : d.traces;
            return {
              ...d,
              blocks: nextBlocks,
              entities: nextEntities,
              layouts: nextLayouts,
              ...(nextTraces ? { traces: nextTraces } : {}),
            };
          }, true, { undoLabel: 'Block Editor' });
          appendLogs([`BEDIT: Updated block definition "${nextBlock.name}" (${nextBlock.entities.length} ${nextBlock.entities.length === 1 ? 'entity' : 'entities'}).`]);
        }}
        onDeleteBlock={(name: string) => {
          if (doc.activeTraceId) {
            appendLogs(['TRACE mode active: exit Trace before deleting block definitions (BEDIT).']);
            return;
          }
          if (currentTab.beditSession) {
            appendLogs(['BEDIT: Save or close the active Block Editor canvas session before deleting blocks.']);
            return;
          }
          const refCount = doc.entities.filter((e) => e.type === 'insert' && e.blockName === name).length;
          const performDeleteBlock = () => {
            const keepNonDeleted = (e: CadEntity) => !(e.type === 'insert' && e.blockName === name);
            commitDocChange(
              (d) => {
                const nextBlocks: typeof d.blocks = {};
                for (const [bName, bDef] of Object.entries(d.blocks)) {
                  if (bName === name) continue;
                  const filteredEnts = bDef.entities.filter(keepNonDeleted);
                  const remappedDyn = bDef.dynamicParams
                    ? remapDynamicVisibilityIndices(bDef.entities, filteredEnts, bDef.dynamicParams)
                    : undefined;
                  nextBlocks[bName] = {
                    ...bDef,
                    entities: filteredEnts,
                    ...(remappedDyn ? { dynamicParams: remappedDyn } : {}),
                  };
                }
                const nextLayouts = d.layouts.map((l) =>
                  l.paperEntities ? { ...l, paperEntities: l.paperEntities.filter(keepNonDeleted) } : l,
                );
                const nextTraces = d.traces?.map((t) => ({ ...t, entities: t.entities.filter(keepNonDeleted) }));
                return {
                  ...d,
                  blocks: nextBlocks,
                  entities: d.entities.filter(keepNonDeleted),
                  layouts: nextLayouts,
                  ...(nextTraces ? { traces: nextTraces } : {}),
                };
              },
              true,
              { undoLabel: `Delete Block "${name}"` },
            );
            appendLogs([`BEDIT: Deleted block "${name}" and ${refCount} model ${refCount === 1 ? 'insertion' : 'insertions'}.`]);
          };
          setConfirmRequest({
            title: trFmt("Delete block \"{v0}\"?", { v0: name }, uiLang),
            message:
              trFmt("Delete block \"{v0}\" and all its references ({v1} in model space plus nested blocks, paper space, and traces)?", { v0: name, v1: refCount }, uiLang),
            confirmLabel: trBi("Delete Block", "Slet blok", uiLang),
            confirmTone: 'danger',
            cancelLabel: trBi("Cancel", "Annullér", uiLang),
            onConfirm: performDeleteBlock,
            onCancel: () => appendLogs([`BEDIT: Cancelled deletion of block "${name}".`]),
          });
        }}
        defaultDrawingFormat={defaultDrawingFormat}
        onUpdateDefaultDrawingFormat={handleUpdateDefaultDrawingFormat}
        showPreviewFeatures={showPreviewFeatures}
        onUpdateShowPreviewFeatures={handleUpdateShowPreviewFeatures}
        hiddenRibbonTabs={hiddenRibbonTabs}
        onUpdateHiddenRibbonTabs={handleUpdateHiddenRibbonTabs}
        commandLearningHints={commandLearningHints}
        onUpdateCommandLearningHints={handleUpdateCommandLearningHints}
        commandComma={commandComma}
        onUpdateCommandComma={handleUpdateCommandComma}
        academyMode={academyMode}
        onUpdateAcademyMode={handleUpdateAcademyMode}
        appUpdate={appUpdate}
        updateTelemetryConsent={updateTelemetryConsent}
        usageCounterEnabled={usageCounterEnabled}
        hasUnsavedWork={scriptRunActive || tabs.some(t => t.dirty || (appUpdate.bundleKind === 'msix' ? !!t.beditSession : !!t.beditSession?.dirty))}
        hasActiveBedit={tabs.some(t => appUpdate.bundleKind === 'msix' ? !!t.beditSession : !!t.beditSession?.dirty)}
        onUpdateAppUpdateMode={handleUpdateAppUpdateMode}
        onUpdateTelemetryConsent={handleUpdateTelemetryConsent}
        onUpdateUsageCounterEnabled={handleUpdateUsageCounterEnabled}
        onOpenFile={() => openFilesDialogRef.current()}
        onCheckAppUpdates={handleCheckAppUpdates}
        onApplyAppUpdate={handleApplyAppUpdate}
        onSkipAppUpdate={handleSkipAppUpdate}
        onOpenUpdateDialog={() => {
          openModal('update');
          void checkForAppUpdates({ manual: true });
        }}
        onSaveAllDrawings={() => handleSaveAll(appUpdate.updateSource === 'store'
          ? { onlyDirty: true } : { onlyDirty: false, preserveRecovery: true })}
        uiLang={uiLang}
        fileAssocStatus={fileAssocStatus}
        fileAssocLoading={fileAssocLoading}
        fileAssocBusy={fileAssocBusy}
        fileAssocMessage={fileAssocMessage}
        suppressDefaultAppPrompt={suppressDefaultAppPrompt}
        onRefreshFileAssociations={() => {
          void fetchFileAssociations();
        }}
        onApplyFileAssociations={applyFileAssociations}
        onOpenWindowsDefaultApps={openWindowsDefaultApps}
        onUpdateSuppressDefaultAppPrompt={handleUpdateSuppressDefaultAppPrompt}
        onUpdateSettings={(patch, opts) => {
          updateSettings(patch, opts);
          if (patch.hatchPattern && activeCommand?.name === 'HATCH') {
            const pattern = patch.hatchPattern;
            setActiveCommand(cur => cur?.name === 'HATCH' ? {
              ...cur, pendingText: undefined,
              prompt: cur.prompt.replace(/Pattern=[^,)]+/, `Pattern=${pattern}`)
                .replace(/GapTol=[^,)]+/, `GapTol=${patch.hatchGapTolerance ?? doc.settings.hatchGapTolerance ?? 0}`),
            } : cur);
          }
          if (patch.units && patch.units !== doc.settings.units) {
            appendLogs([opts?.convertDrawing
              ? historyLine('UNITSWITCH: Converted drawing to "{unit}" (scale factor {factor}).', {
                  unit: patch.units, factor: symbolUnitScale(doc.settings.units, patch.units).toFixed(5),
                })
              : `${trUi("Units", uiLang)} ${doc.settings.units} → ${patch.units}. ${trUi("Coordinates stay unchanged unless you convert the whole drawing.", uiLang)}`]);
          }
        }}
        onUpdateDimStyle={updateDimStyle}
        onOpenDimStyles={() => openToolPanel('styles', 'dim')}
        onUxOverlayChange={setUxOverlay}
        onSelectIds={setSelectedIds}
        onSwitchSpace={switchSpace}
        onCreateMText={(text, pos, height, width, rotDeg, standard) => {
          if (!text.trim()) {
            clearDialogDraft('MTEXT');
            setMtextDraft(null);
            return;
          }
          // papirrum-skriv: on a sheet the note goes on that sheet, in paper mm; the model is not changed.
          const sheet = doc.activeSpace !== 'model' ? paperSpaceView(doc) : null;
          if (doc.activeSpace !== 'model' && !sheet) {
            const draft: MTextDraft = { text, px: pos.x, py: pos.y, height, width, rot: rotDeg };
            setMtextDraft(draft);
            stashDialogDraft('MTEXT', draft);
            rejectModelCommandInPaperSpace('MTEXT');
            return;
          }
          clearDialogDraft('MTEXT');
          setMtextDraft(null);
          const target = sheet ?? doc;
          const styleName = target.currentTextStyle;
          const activeStyle = styleName ? target.textStyles?.find((s) => s.name === styleName) : undefined;
          const ent: CadEntity = {
            ...makeBaseProps(target),
            layer: target.layers.some((l) => l.name === 'TEXT') ? 'TEXT' : target.currentLayer,
            type: 'mtext',
            // The dialog's position and rotation are in the current UCS (tekst-i-drejet-ucs-01); a sheet's is the paper.
            position: dialogPointToWorld(pos, target.ucs),
            text,
            height,
            ...((standard && !sheet && !activeStyle?.annotative && !activeStyle?.height) ? { standardHeight: height } : {}),
            width,
            rotation: dialogRotationToWorld(rotDeg, target.ucs),
            lineSpacing: 1.35,
            ...(styleName ? { styleName } : {}),
            ...(activeStyle?.fontFamily ? { fontFamily: activeStyle.fontFamily } : {}),
            ...(activeStyle?.bold ? { bold: true } : {}),
            ...(activeStyle?.italic ? { italic: true } : {}),
            ...(activeStyle?.annotative ? { annotative: true } : {}),
          };
          const addNote = (d: CadDocument): CadDocument => ({ ...d, entities: [...d.entities, ent] });
          commitDocChange(sheet ? paperPatch(doc.activeSpace, addNote) : addNote, true, { undoLabel: 'Multiline Text' });
          appendLogs(['MTEXT placed.']);
        }}
        onCreateTable={(tableProps: Omit<TableEntity, 'id' | 'type' | 'layer' | 'color' | 'linetype' | 'lineweight' | 'ltscale'>) => {
          const ent: TableEntity = {
            ...makeBaseProps(doc),
            layer: tableLayerFor(doc),
            type: 'table',
            ...tableProps,
          };
          handleStartPlaceEntities({
            label: 'TABLE',
            entities: [ent],
            anchor: ent.position,
            noun: `table (${ent.rows}×${ent.cols})`,
            returnTo: { dialog: 'table', draftKey: 'TABLE' },
          });
        }}
        onSaveView={(name) => {
          const nv: NamedView = {
            id: createId(),
            name,
            camera: { ...doc.camera },
          };
          commitDocChange((d) => ({ ...d, namedViews: [...d.namedViews, nv] }), false);
          recordUsageWorkflowDone('views');
          appendLogs([`VIEW: Saved named view "${name}".`]);
        }}
        onRestoreView={(cam) => {
          commitDocChange((d) => ({ ...d, camera: { ...cam } }), false);
          recordUsageWorkflowDone('views');
          appendLogs(['VIEW: Restored saved camera view.']);
        }}
        onDeleteView={(id) => {
          commitDocChange((d) => ({ ...d, namedViews: d.namedViews.filter((v) => v.id !== id) }), false);
          appendLogs(['VIEW: Deleted saved view.']);
        }}
      />
      {dialog === 'v4Studio' && (
        <V4StudioDialog
          doc={doc}
          initialTab={(dialogTab as V4StudioTab | undefined) ?? 'styles'}
          onApplyDoc={(updater, logMsg, nextSel, onOutcome) => {
            commitDocChange(updater, true, {
              undoLabel: undoLabelFromLog(logMsg, 'Text Styles'),
              onOutcome: (applied) => {
                if (applied) {
                  recordUsageWorkflowDone('v4Studio');
                  if (nextSel) setSelectedIds(nextSel);
                  appendLogs([logMsg]);
                }
                onOutcome?.(applied);
              },
            });
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {!offerOutlines && dialog === 'camStudio' && (
        <CamStudioDialog
          key={currentTab.tabId}
          doc={doc}
          uiLang={uiLang}
          selectedIds={selectedIds}
          onApplyDoc={(updater, logMsg, nextSel, onOutcome) => {
            const prevSel = nextSel ? new Set(selectedIds) : null;
            if (nextSel) setSelectedIds(nextSel);
            commitDocChange(updater, true, {
              undoLabel: undoLabelFromLog(logMsg, 'Geometry Doctor'),
              onOutcome: (applied) => {
                if (applied) {
                  recordUsageWorkflowDone('camStudio');
                  if (nextSel) setSelectedIds(nextSel);
                  appendLogs([logMsg]);
                } else if (prevSel) {
                  setSelectedIds(prevSel);
                }
                onOutcome?.(applied);
              },
            });
          }}
          onDownloadText={(fileName, content, mime = 'text/plain', skipLog = false) => {
            void downloadBlobWithUsage(new Blob([content as BlobPart], { type: mime }), fileName, fileName, 'camStudio');
            if (!skipLog) appendLogs([`Exported "${fileName}".`]);
          }}
          onExportOutcome={(cmd, fb) => {
            appendLogs(fb.logLines);
            publishOutcome({
              cmd,
              summary: fb.summary,
              tone: fb.tone,
              details: fb.details.length ? fb.details : undefined,
              tabId: currentTab.tabId,
            }, doc);
          }}
          resumeScope={camResume}
          onRunCommand={(cmd, scopeIds, resume) => {
            if (resume) dogboneReturn.current = { tab: currentTab.tabId, scope: resume, ids: new Set(selectedIds) };
            // The Studio's own scope (selection or whole drawing) becomes the canvas command's noun-first scope
            if (!scopeIds) return runCommandByName(cmd);
            const scope = new Set(scopeIds);
            setSelectedIds(scope);
            runCommandByName(cmd, false, scope);
          }}
          onZoomWindow={handleZoomWindow}
          onSelectEntities={(ids) => setSelectedIds(new Set(ids))}
          onOpenNesting={(request) => {
            // Nest again: the same parts (their originals) are the Studio's selection, with the run's quantities
            if (request && 'run' in request) setSelectedIds(new Set(request.quantities.flatMap((q) => q.sourceIds)));
            setNestRouterStart(request ?? null);
            openModal('nesting');
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {!offerOutlines && dialog === 'nesting' && (
        <NestingDialog
          doc={doc}
          selectedIds={selectedIds}
          remnantEnabled={isFeatureEnabled('nesting_remnant', showPreviewFeatures)}
          initialTab={dialogTab}
          routerStart={nestRouterStart}
          onStartRemnantPick={() => {
            if (doc.activeSpace !== 'model') {
              appendLogs(['NESTREMNANT: Switch to Model Space to pick a remnant outline.']);
              return;
            }
            // The selection (the parts to nest) stays as it is: the pick only names the remnant.
            setDialog(null);
            setDialogTab(undefined);
            const st = createNestRemnantPickState(true);
            setActiveCommand(st);
            appendLogs([st.prompt]);
          }}
          openTabs={tabs.map((t) => ({ id: t.tabId, title: t.sourceFileName ?? t.doc.name, doc: t.doc }))}
          onApplyDoc={(updater, logs, nextSel, onOutcome, zoomExtents) => {
            const nestTabId = currentTab.tabId;
            const runsBefore = nestRunsInDrawing(doc);
            commitDocChange(updater, true, {
              undoLabel: '2D Sheet Nesting',
              onOutcome: (applied, _rejected, nestedDoc) => {
                if (applied) {
                  recordUsageWorkflowDone('nesting');
                  progress(currentTab.example?'exercise':'result');
                  if (nextSel) setSelectedIds(nextSel);
                  appendLogs(logs);
                  if (zoomExtents) handleZoomExtents();
                  // The originals stay where they are: offer the cutting file of the sheets in one click.
                  const nestInfo = nestedDoc ? inspectNestExport(nestedDoc) : undefined;
                  // How many sheets, the parts on each, and what is not on them (nesting-alle-plader-01).
                  const sheetsSummary = nestInfo ? nestAppliedSummary(nestInfo, uiLang) : '';
                  if (sheetsSummary) appendLogs([sheetsSummary]);
                  // An earlier nest of the same parts that Apply replaced, and every nest the drawing now holds: the
                  // counts are those "Sheets only" writes (User Test r2 bug 5).
                  const runsAfter = nestedDoc ? nestRunsInDrawing(nestedDoc) : [];
                  // A nest that keeps sheets with other parts was replaced only for these parts (User Test r3).
                  let replacedSheets = 0;
                  let keptSheets = 0;
                  for (const r of runsBefore) {
                    const a = runsAfter.find((x) => x.run === r.run);
                    if (!a) replacedSheets += r.sheets;
                    else if (a.parts < r.parts) {
                      replacedSheets += Math.max(0, r.sheets - a.sheets);
                      keptSheets += a.sheets;
                    }
                  }
                  const replacedNote = keptSheets > 0
                    ? trFmt('The earlier copies of these parts were replaced. Earlier sheets removed: {gone}. Sheets with other parts that stay: {kept}.', { gone: replacedSheets, kept: keptSheets }, uiLang, 'nestPrior')
                    : replacedSheets === 0 ? ''
                    : replacedSheets === 1
                      ? trUi('The earlier nest of the same parts (1 sheet) was replaced.', uiLang, 'nestPrior')
                      : trFmt('The earlier nest of the same parts ({count} sheets) was replaced.', { count: replacedSheets }, uiLang, 'nestPrior');
                  const allNote = nestInfo && runsAfter.length > 1
                    ? trFmt('The drawing holds {nests} nests: {sheets} sheets with {parts} packed parts. Sheets only writes all of them.', {
                      nests: runsAfter.length,
                      sheets: nestInfo.sheetParts.length || runsAfter.reduce((n, r) => n + r.sheets, 0),
                      parts: nestInfo.packedParts,
                    }, uiLang, 'nestPrior')
                    : '';
                  if (nestInfo?.ask || replacedNote || allNote) {
                    const notice = [replacedNote, nestInfo ? nestAppliedNotice(uiLang, nestInfo.doubled) : '', allNote, sheetsSummary].filter(Boolean).join(' ');
                    nestSheetsNotice.current = { notice, tabId: nestTabId, replaced: replacedSheets > 0 || keptSheets > 0 };
                    setFileNotice(notice);
                  }
                }
                onOutcome?.(applied);
              },
            });
          }}
          onDownloadText={(fileName, content, mime = 'text/plain') => {
            void downloadBlobWithUsage(new Blob([content as BlobPart], { type: mime }), fileName, fileName, 'nesting');
            appendLogs([historyLine('Exported "{file}".', { file: fileName })]);
          }}
          onRepairDoc={(updater, logMsg) => {
            commitDocChange(updater, true, {
              undoLabel: undoLabelFromLog(logMsg, '2D Sheet Nesting'),
              onOutcome: (applied) => { if (applied) appendLogs([logMsg]); },
            });
          }}
          onShowOnDrawing={(ids, p1, p2, logLine) => {
            // An outline that does not close: close the Studio, select it and zoom to it (settings are kept).
            setDialog(null);
            setDialogTab(undefined);
            setSelectedIds(new Set(ids));
            handleZoomWindow(p1, p2);
            appendLogs([logLine]);
          }}
          onClose={() => setDialog(null)}
        />
      )}
      {(dialog === 'engrave' || engraveParked) && (
        <EngraveDialog
          preferences={engravingSettings.current.get(engraveTabId ?? currentTab.tabId)}
          remember={(settings) => engravingSettings.current.set(engraveTabId ?? currentTab.tabId, settings)}
          hidden={engraveParked}
          drawingActive={engraveTabId === null || engraveTabId === currentTab.tabId}
          doc={doc}
          drawingFileName={currentTab.sourceFileName ?? `${doc.name}.dxf`}
          selectionIds={dialogTab === 'selection' ? [...selectedIds] : undefined}
          onApplyDoc={(updater, logMsg) => {
            commitDocChange(updater, true, {
              undoLabel: 'Engrave File Name',
              onOutcome: (applied) => {
                if (applied) {
                  recordUsageWorkflowDone('engrave');
                  appendLogs([logMsg]);
                }
              },
            });
          }}
          onStartCanvasPlace={(payload, keepStudio) => {
            if (doc.activeSpace !== 'model') {
              appendLogs(['ENGRAVE: Switch to Model Space before placing engraving text.']);
              return;
            }
            // Park the studio (rows and edits are kept). With other files it comes back after placing; with only
            // the open drawing it comes back on Esc (a committed placement closes it to show the result).
            engraveParkRef.current = { single: !keepStudio, pendingCommit: false };
            setEngraveParked(true);
            setDialog(null);
            setActiveCommand(createEngravePlaceState(payload));
            appendLogs([
              `ENGRAVE: Click inside the part to place "${payload.text}" (R = rotate +90°, Esc = cancel)${keepStudio ? ' — the studio comes back afterwards' : ''}.`,
            ]);
          }}
          onDownload={(blob, fileName) => {
            void downloadBlobWithUsage(blob, fileName, fileName, 'engrave');
            appendLogs([`Exported "${fileName}".`]);
          }}
          onLog={(msg) => appendLogs([msg])}
          onClose={() => {
            engraveParkRef.current = null;
            setEngraveParked(false);
            setEngraveTabId(null);
            setDialog(null);
          }}
        />
      )}
      {dialog === 'splitParts' && (
        <SplitPartsDialog
          doc={doc}
          selectedIds={selectedIds}
          uiLang={uiLang}
          onDownloadBinary={(fileName, data, mime = 'application/octet-stream') => {
            void downloadBlobWithUsage(new Blob([data as BlobPart], { type: mime }), fileName, fileName, 'splitParts');
          }}
          onDownloadText={(fileName, content, mime = 'text/plain') => {
            void downloadBlobWithUsage(new Blob([content], { type: mime }), fileName, fileName, 'splitParts');
          }}
          onOpenDocsAsTabs={(entries, meta) => {
            if (entries.length === 0) return;
            recordUsageWorkflowDone('splitParts');
            const canvas = canvasRef.current;
            const w = canvas?.clientWidth || 900;
            const h = canvas?.clientHeight || 600;
            // Parts keep a reference (no copy) to the file they were split from, labelled as such in Feedback —
            // only when they were split from this tab's drawing, never from a file loaded inside Split Parts.
            const parentSource = meta?.fromActiveDrawing === false ? null : currentTab.openedSourceFile;
            const partSource: CapturedSourceFile | null = parentSource ? { ...parentSource, relation: 'split-from' } : null;
            const newTabs = entries.map(({ doc: partDoc, fileName }) => {
              const fitted = { ...partDoc, camera: fitCameraForDoc(partDoc, w, h) };
              return { ...makeFreshTab(fitted, fileName, partSource), dirty: true };
            });
            const nextFirstIdx = tabsRef.current.length;
            const nextTabs = enforceCapturedSourceBudget([...tabsRef.current, ...newTabs], nextFirstIdx);
            tabsRef.current = nextTabs;
            setTabs(nextTabs);
            setActiveTabIdx(nextFirstIdx);
            clearAllCommands();
          }}
          onApplyCleanupToActiveDoc={(updater, logMsg, onOutcome, options) => {
            if (doc.activeTraceId || doc.activeSpace !== 'model') {
              appendLogs(['SPLITPARTS: Active drawing cleanup requires Model Space with no active Trace overlay.']);
              onOutcome?.(false);
              return;
            }
            commitDocChange(updater, true, {
              undoLabel: 'Split Parts',
              onOutcome: (applied) => {
                if (applied) {
                  if (options?.recordUsage !== false) recordUsageWorkflowDone('splitParts');
                  appendLogs([logMsg]);
                }
                onOutcome?.(applied);
              },
            });
          }}
          onLog={(lines) => appendLogs(lines)}
          onClose={() => setDialog(null)}
        />
      )}
      {!offerOutlines && dialog === 'laserClean' && (
        <LaserCleanupDialog
          doc={doc}
          selectedIds={selectedIds}
          onApplyDoc={(updater, logMsg, leftovers) => {
            commitDocChange(updater, true, {
              undoLabel: 'DXF Laser Cleanup',
              onOutcome: (applied, _rejected, finalDoc) => {
                if (applied) {
                  recordUsageWorkflowDone('laserClean');
                  progress(currentTab.example?'exercise':'result');
                  // What is still to check (open contours, double cuts) stays selected and is shown in the
                  // result bar with Show (zoom + mark) — the studio has closed, so its warning is gone.
                  const present = new Set((finalDoc ?? doc).entities.map((e) => e.id));
                  const leftIds = leftovers.ids.filter((id) => present.has(id));
                  const copy = leftovers.cleanedCopy;
                  setSelectedIds(new Set(leftIds));
                  appendLogs([logMsg]);
                  handleZoomExtents();
                  const activeTabNow = tabsRef.current.find((t) => t.tabId === currentTab.tabId);
                  publishOutcome(
                    {
                      cmd: 'LASERCLEAN',
                      summary: logMsg,
                      tone: leftIds.length > 0 ? 'warn' : 'success',
                      changedIds: leftIds.length > 0 ? leftIds : undefined,
                      gapPoints: leftovers.openEnds.length > 0 ? leftovers.openEnds : undefined,
                      persistent: leftIds.length > 0,
                      extraAction: copy === null ? undefined : copy ? {
                        label: lcText(LC_STUDIO.saveCleaned, uiLang, { format: copy.format }),
                        labelForLang: lang => lcText(LC_STUDIO.saveCleaned, lang, { format: copy.format }),
                        testId: 'outcome-laser-compact-btn', tone: 'primary',
                        onClick: copy.download,
                      } : {
                        label: lcText(LC_STUDIO.laserCopy, uiLang),
                        labelForLang: lang => lcText(LC_STUDIO.laserCopy, lang),
                        testId: 'outcome-laser-compact-btn', tone: 'primary',
                        onClick: () => saveLaserCopyRef.current(true),
                      },
                      undoDepth: activeTabNow ? activeTabNow.undoStack.length : undefined,
                    },
                    finalDoc ?? doc,
                  );
                }
              },
            });
          }}
          onDownload={(blob, fileName) => {
            void downloadBlobWithUsage(blob, fileName, fileName, 'laserClean');
            appendLogs([`Exported "${fileName}".`]);
          }}
          onLog={(msg) => appendLogs([msg])}
          onClose={() => setDialog(null)}
        />
      )}
      {(aiLaserParked || (!offerOutlines && dialog === 'aiToLaser')) && (
        <AiToLaserDialog
          doc={doc}
          selectedIds={selectedIds}
          uiLang={uiLang}
          laserHeal={isFeatureEnabled('laser_heal', showPreviewFeatures)}
          loadDrawing={aiLaserLoadDrawing}
          onApplyDoc={(updater, logMsg, applyOpts) => {
            const hadIds = new Set(doc.entities.map((e) => e.id));
            commitDocChange(updater, true, {
              undoLabel: 'Laser Studio',
              onOutcome: (applied, _rejected, finalDoc) => {
                if (applied) {
                  setSelectedIds(new Set());
                  appendLogs([logMsg]);
                  // Zoom to the result itself — a small part placed beside a large drawing must not end up as a
                  // speck in a zoom-extents view (UX test R4).
                  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
                  if (finalDoc && finalDoc.activeSpace === 'model') {
                    for (const e of finalDoc.entities) {
                      if (hadIds.has(e.id)) continue;
                      const b = entityBBoxForReveal(e, finalDoc);
                      if (!Number.isFinite(b.minX) || !Number.isFinite(b.maxX)) continue;
                      minX = Math.min(minX, b.minX); minY = Math.min(minY, b.minY);
                      maxX = Math.max(maxX, b.maxX); maxY = Math.max(maxY, b.maxY);
                    }
                  }
                  if (Number.isFinite(minX) && maxX - minX + (maxY - minY) > 0) {
                    const pad = Math.max(maxX - minX, maxY - minY) * 0.12;
                    handleZoomWindow({ x: minX - pad, y: minY - pad }, { x: maxX + pad, y: maxY + pad });
                  } else {
                    handleZoomExtents();
                  }
                  // The studio closes: confirm on the canvas what happened and what the colours mean (UX test R1).
                  if (applyOpts?.notice) {
                    setFileNotice(trUi(
                      'Laser Studio: applied to the drawing — red = CUT, blue = SCORE, green = ENGRAVE. Ctrl+Z undoes it.',
                      uiLang,
                    ));
                  }
                }
              },
            });
          }}
          onDownload={(blob, fileName) => {
            downloadBlob(blob, fileName);
            appendLogs([`Exported "${fileName}".`]);
          }}
          onLog={(msg) => appendLogs([msg])}
          peeking={aiLaserParked}
          notice={aiLaserNotice}
          onUndo={() => handleUndo()}
          onRedo={() => handleRedo()}
          onPeekChange={(peeking) => {
            // Back to the studio after switching drawing tab while it stepped aside: return to the drawing it
            // was opened on, so Apply never writes into another tab (council R1).
            if (!peeking) returnToAiLaserTab();
            setAiLaserParked(peeking);
            setDialog(peeking ? null : 'aiToLaser');
          }}
          onClose={() => {
            setAiLaserParked(false);
            setDialog(null);
          }}
        />
      )}
      {dialog === 'v5Studio' && (
        <V5StudioDialog
          doc={doc}
          drawingTabName={currentTab.sourceFileName ?? formatDrawingFileName(doc.name, defaultDrawingFormat)}
          beditSession={currentTab.beditSession}
          selectedIds={selectedIds}
          initialTab={((dialogTab?.split(':')[0]) as V5StudioTab | undefined) ?? 'trace'}
          initialPartKind={
            dialogTab === 'stdpart:gear'
              ? 'din867-gear'
              : dialogTab?.startsWith('stdpart:')
                ? (dialogTab.slice('stdpart:'.length) as StandardPartKind)
                : undefined
          }
          uiLang={uiLang}
          onStartPlaceSymbol={(block, displayName, scale, rotDeg) => {
            handleStartPlaceSymbol(block, displayName, scale, rotDeg, 'v5Studio');
          }}
          onStartPlaceSheetIndex={(label, entities, anchor, logTemplate, destination) => {
            if (doc.activeTraceId) {
              return trBi('Exit Trace before placing the index.', 'Afslut sporing, før du placerer tegningslisten.', uiLang);
            }
            if (destination !== 'model' && !doc.layouts.some(l => l.id === destination)) {
              return trBi('Select a sheet.', 'Vælg et ark.', uiLang);
            }
            if (doc.activeSpace !== destination) {
              setSelectedIds(new Set());
              commitDocChange((d) => ({ ...d, activeSpace: destination }), false);
            }
            const nextPlace = createPlaceEntitiesState(label, entities, anchor, logTemplate, uiLang, destination);
            pendingWorkflowDoneRef.current = { cmdName: nextPlace.name, workflowId: 'v5Studio' };
            setActiveCommand(nextPlace);
            appendLogs(['Click to place the top-left corner. Esc cancels.']);
            return true;
          }}
          onApplyDoc={(updater, logMsg, nextSel, revealTrace) => {
            if (doc.activeTraceId || doc.activeSpace !== 'model') return false;
            commitDocChange(updater, true, {
              undoLabel: undoLabelFromLog(logMsg, 'ISO / DIN Parts & Gears'),
              onOutcome: (applied) => {
                if (applied) {
                  recordUsageWorkflowDone('v5Studio');
                  if (revealTrace) handleZoomExtents();
                  if (nextSel) setSelectedIds(nextSel);
                  appendLogs([logMsg]);
                }
              },
            });
            return true;
          }}
          onDownloadText={(fileName, content, mime = 'text/plain') => {
            void downloadBlobWithUsage(new Blob([content], { type: mime }), fileName, fileName, 'v5Studio');
            appendLogs([`Exported "${fileName}".`]);
          }}
          onDownloadBlob={(fileName, bytes, mime) => {
            void downloadBlobWithUsage(new Blob([bytes as BlobPart], { type: mime }), fileName, fileName, 'v5Studio');
            appendLogs([`Exported "${fileName}" (${bytes.length} bytes).`]);
          }}
          onAttachImage={() => imageInputRef.current?.click()}
          onClose={() => {
            setDialog(null);
            setDialogTab(undefined);
          }}
        />
      )}
      </PanelUndoContext.Provider>
      <NewTemplateMenu
        open={templateMenuState.open}
        anchorRect={templateMenuState.anchorRect}
        position={templateMenuState.position}
        uiLang={uiLang}
        onClose={() => setTemplateMenuState({ open: false, anchorRect: null, position: null })}
        onSelectTemplate={handleNewFromTemplate}
        onOpenTemplateFile={() => templateInputRef.current?.click()}
        startTemplateId={startupTemplateId(defaults.drawing, defaults.units)}
        renderMyTemplates={recentTemplates.length ? (close) => (
          <MyTemplatesList entries={recentTemplates} lang={uiLang}
            onOpen={(entry) => { close(); void openRecent(entry); }}
            onRemove={(entry) => void removeRecentDrawing(entry.id)} />
        ) : undefined}
      />
      <TabActionMenu
        open={tabMenuState.open}
        position={tabMenuState.position}
        anchorRect={tabMenuState.anchorRect}
        targetTab={
          tabMenuState.targetTabIdx !== null ? fileTabSummaries[tabMenuState.targetTabIdx] ?? null : null
        }
        tabCount={tabs.length}
        dirtyTabCount={dirtyTabCount}
        closableSavedTabCount={closableSavedTabCount}
        uiLang={uiLang}
        onClose={() => setTabMenuState({ open: false, position: null, anchorRect: null, targetTabIdx: null })}
        returnFocusRef={tabsMenuBtnRef}
        onSaveTab={(idx) => handleSaveTabByIndex(idx)}
        onSaveAsTab={(idx) => handleOpenSaveAs(idx)}
        onExportPdfTab={(idx) => {
          setActiveTabIdx(idx);
          clearAllCommands();
          openModal('plot');
        }}
        onRenameTab={(idx) => handleOpenRenameDrawing(idx)}
        onDuplicateTab={(idx) => handleDuplicateTab(idx)}
        onCloseTab={(idx) => closeTab(idx)}
        onCloseOtherTabs={(idx) => requestCloseOtherTabs(idx >= 0 ? idx : safeIdx)}
        onCloseSavedTabs={handleCloseSavedTabs}
        onCloseAllTabs={requestCloseAllTabs}
        onSaveAll={() => {
          handleSaveAll();
        }}
        onOpenBatchPdf={() => handleOpenBatchExport('pdf-merged')}
        onOpenBatchExport={() => handleOpenBatchExport('dxf-zip')}
      />
      <SaveAsDialog
        open={dialog === 'saveAs'}
        initialName={(() => {
          // The name the tab was last opened or saved under (a save to a newly picked name does not rename the drawing).
          const savedBase = saveAsTab?.sourceFileName?.replace(/\.(dxf|dwg|f2d|json)$/i, '');
          return savedBase || (saveAsTab?.doc.name ?? doc.name);
        })()}
        initialFormat={saveAsArrayNotice && saveAsFormat === 'dxf' ? 'f2d' : saveAsFormat}
        currentTabFileName={saveAsTab?.sourceFileName ?? formatDrawingFileName(saveAsTab?.doc.name ?? doc.name, saveAsFormat)}
        dxfArrayNotice={saveAsArrayNotice}
        beditBlockName={saveAsTab?.beditSession?.blockName ?? null}
        desktop={Boolean(getTauriInvoke())}
        uiLang={uiLang}
        error={saveAsError}
        busy={saveAsBusy}
        onClose={() => {
          setDialog(null);
          setRenameTabId(null);
          setSaveAsError(null);
        }}
        svgText={saveAsSvgText}
        onConfirm={handleSaveAsConfirm}
      />
      <SvgExportDialog
        open={svgExportAsk !== null}
        text={svgExportText}
        uiLang={uiLang}
        onClose={closeSvgExport}
        onConfirm={confirmSvgExport}
      />
      <BatchExportDialog
        open={dialog === 'batchExport'}
        initialFormat={batchExportInitialFormat}
        tabs={batchTabs}
        uiLang={uiLang}
        onClose={() => setDialog(null)}
        onOpenLayers={(tabId) => {
          const idx = tabsRef.current.findIndex((t) => t.tabId === tabId);
          if (idx >= 0) {
            activeTabIdRef.current = tabId;
            setActiveTabIdx(idx);
          }
          openLayersPanel();
        }}
        onExport={handleBatchExport}
      />
      <CloseAllConfirmDialog
        open={closeConfirmState !== null}
        mode={closeConfirmState?.mode ?? 'all'}
        unsavedTabs={closeConfirmState?.unsavedTabs ?? []}
        totalToClose={closeConfirmState?.totalToClose ?? 0}
        uiLang={uiLang}
        onCancel={() => setCloseConfirmState(null)}
        onSaveAndClose={() => {
          const state = closeConfirmState;
          if (!state) return;
          const before = tabsRef.current;
          const keep = state.mode === 'others' ? before.find(t => t.tabId === state.keepTabId) : undefined;
          if (state.mode === 'others' && !keep) {
            setCloseConfirmState(null);
            setFileNotice(tabsChangedNotice());
            return;
          }
          const targets = before.filter(t => t !== keep);
          setCloseConfirmState(null);
          void (async () => {
            // Unsaved tabs started from a template always prompt with Save As… first so the template is never overwritten;
            // cancelling any Save As aborts closing without data loss.
            const dirtyTemplateTabs = targets.filter(t => t.fromTemplate && (t.dirty || t.beditSession?.dirty));
            for (const tplTab of dirtyTemplateTabs) {
              if (tplTab.beditSession?.dirty) {
                setFileNotice(trBi("The tab changed. Review it before closing.", "Fanen er ændret. Kontrollér tegningen inden lukning.", uiLang));
                return;
              }
              const live = tabsRef.current.find(t => t.tabId === tplTab.tabId);
              if (!live || live.editRevision !== tplTab.editRevision) {
                setFileNotice(trBi("Tabs changed while saving. Review them before closing.", "Fanerne blev ændret. Kontrollér dem inden lukning.", uiLang));
                return;
              }
              const savedTpl = await handleSaveProject(undefined, false, undefined, live, true, true);
              if (!savedTpl) return;
            }
            const stillDirty = tabsRef.current.some(t => t.tabId !== keep?.tabId && (t.dirty || t.beditSession?.dirty));
            if (stillDirty) {
              const savedRest = await handleSaveAll({ onlyDirty: true, closing: true, except: keep?.tabId });
              if (!savedRest) return;
            }
            const latest = tabsRef.current;
            const remaining = latest.filter(t => t.tabId !== keep?.tabId);
            if (!canCloseSavedTabs(remaining, targets, true) || (keep && !latest.some(t => t.tabId === keep.tabId))) {
              setFileNotice(trBi("Tabs changed while saving. Review them before closing.", "Fanerne blev ændret. Kontrollér dem inden lukning.", uiLang));
              return;
            }
            if (keep) executeCloseOtherTabs(latest.findIndex(t => t.tabId === keep.tabId));
            else executeCloseAllTabs();
          })();
        }}
        onDiscardAndClose={() => {
          const state = closeConfirmState;
          if (!state) return;
          // Discard only what the question listed: never a tab opened or edited since, never another tab to keep.
          if (!discardMatchesQuestion(state.unsavedTabs, tabsRef.current, state.mode === 'others' ? state.keepTabId : undefined)) {
            setCloseConfirmState(null);
            setFileNotice(tabsChangedNotice());
            appendLogs([tabsChangedNotice()]);
            return;
          }
          if (state.mode === 'others') {
            executeCloseOtherTabs(tabsRef.current.findIndex(t => t.tabId === state.keepTabId));
          } else {
            executeCloseAllTabs();
          }
        }}
      />
      <WindowCloseConfirmDialog
        open={windowClosePrompt !== null}
        unsavedTabs={windowClosePrompt?.unsavedTabs ?? []}
        hasDirtyBedit={windowClosePrompt?.hasDirtyBedit ?? false}
        scriptRunning={windowClosePrompt?.scriptRunning ?? false}
        focusNonce={windowClosePrompt?.focusNonce ?? 0}
        uiLang={uiLang}
        onStay={() => {
          void windowCloseControllerRef.current?.handleStay();
        }}
        onSaveAndClose={() => {
          void windowCloseControllerRef.current?.handleSaveAndClose();
        }}
        onDiscardAndClose={() => {
          void windowCloseControllerRef.current?.handleDiscardAndClose();
        }}
      />
      <RenameDrawingDialog
        open={dialog === 'renameDrawing'}
        initialName={
          (tabs.find((t) => t.tabId === renameTabId) ?? currentTab).doc.name
        }
        format={resolveDrawingFileFormat(
          (tabs.find((t) => t.tabId === renameTabId) ?? currentTab).sourceFileName,
          defaultDrawingFormat,
        )}
        uiLang={uiLang}
        onClose={() => {
          setDialog(null);
          setRenameTabId(null);
        }}
        onConfirm={handleRenameDrawingConfirm}
      />
      <ConfirmDialog request={downloadQuestion} onDismiss={() => setDownloadQuestion(null)} />
      <ConfirmDialog request={confirmRequest} onDismiss={() => setConfirmRequest(null)} />
      {layerDeleteRequest && (
        <LayerDeleteDialog
          doc={doc}
          request={layerDeleteRequest}
          onCancel={() => {
            setLayerDeleteRequest(null);
            appendLogs(['LAYDEL: Nothing was deleted.']);
          }}
          onDelete={(name) => {
            setLayerDeleteRequest(null);
            const line = layerDeleteResultLine(doc, name);
            commitDocChange((d) => layerDeleteForce(d, name), true);
            appendLogs([line, ...unchangedXrefLines(doc, name)]);
          }}
          onMove={(name, target) => {
            setLayerDeleteRequest(null);
            const lines = layerMoveResultLines(doc, name, target);
            commitDocChange((d) => layerMerge(d, name, target), true);
            appendLogs(lines);
          }}
        />
      )}
      <CommaChoiceDialog units={doc.settings.units} request={commaQuestion} onChoose={handleCommaChoice} onCancel={handleCommaQuestionCancel} />
      {/* Feedback opened from a tool's own ⚑ Feedback button: stacks above the still-open tool (no work lost). */}
      <ContextFeedbackHost
        doc={exportableDoc}
        selectedCount={selectedIds.size}
        undoDepth={(currentTab.beditSession ? currentTab.beditSession.undoStack : currentTab.undoStack).length}
        redoDepth={(currentTab.beditSession ? currentTab.beditSession.redoStack : currentTab.redoStack).length}
        theme={theme}
        defaultSaveFormat={defaultDrawingFormat}
        activeCommand={activeCommand?.name ?? null}
        // Same attachment wiring as the global Feedback dialog: this tab's own original file, a file that just
        // failed to open (opt-in) and the EN/DA attachment labels.
        sourceFile={currentTab.openedSourceFile ?? null}
        tabFileName={activeTabFileName}
        failedOpenFile={failedOpenFile}
        onFailedOpenReported={() => setFailedOpenFile(null)}
        uiLang={uiLang}
        onCaptureCanvasPng={captureCanvasPngForFeedback}
        onDownloadBlob={(blob, filename) => downloadBlobWithUsage(blob, filename, filename, 'feedback')}
        onLog={appendLogs}
      />
      {appUpdate.status === 'installing' && (
        <div
          ref={installingShieldRef}
          className="update-installing-shield"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="update-installing-title"
          aria-live="assertive"
          tabIndex={-1}
          data-testid="update-installing-lock"
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onDrop={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
        >
          <div id="update-installing-title" className="update-installing-card">
            {tUi('update.dialog.installing', uiLang)}
          </div>
        </div>
      )}
    </div>
    </SheetViewContext.Provider>
    </UiLanguageProvider>
  );
};
