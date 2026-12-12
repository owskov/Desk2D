import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ContextFeedbackButton } from './ContextFeedback';
import {
  AppLanguage,
  CadDocument,
  extractDroppedFiles,
  hasFileDragPayload,
} from '@core/index';
import {
  analyzeSplitParts,
  applySplitTextCleanupToDocument,
  buildSplitBomAndManifest,
  buildSplitPartDocument,
  buildSplitPartsExportBatch,
  BUILTIN_SPLIT_PROFILES,
  cloneProfile,
  countSplitCleanupTargets,
  createDefaultSplitProfile,
  gapLengthToMm,
  getSplitAnalysisProfileKey,
  splitAnalysisSettingsOf,
  OUTLINE_GAP_MAX_MM,
  outlineGapLines,
  parsePartMetadataFromTexts,
  previewSplitCleanupTexts,
  readCustomSplitProfiles,
  remapOverridesAfterMerge,
  remapSplitStateToRedetectedParts,
  splitGapUndoOf,
  splitGapUndoPartIds,
  splitGapLinesDetected,
  type SplitGapCloseStep,
  type SplitGapDialogState,
  renderSplitTemplate,
  resolveSplitPartsForExport,
  supportsSaveToDirectoryPicker,
  validateSplitProfile,
  writeCustomSplitProfiles,
  type BrowserDirectoryHandle,
  type DetectedFrameCandidate,
  type DetectedSplitPart,
  type DetectedTextItem,
  type OutlineGap,
  type ResolvedSplitPartForExport,
  type SplitBatchExportOutput,
  type SplitCustomerProfile,
  type SplitDetectionMode,
  type SplitExportFormat,
  type SplitAnalysisResult,
  type SplitManualOverrides,
  type SplitOriginMode,
  type SplitPartEntities,
  type SplitPartUserEdit,
  type SplitSlotField,
  type SplitTextAction,
  type SplitTextAssociationDirection,
  type SplitTextParseMode,
} from '@export/index';
import {
  NESTING_FILE_ACCEPT,
  NESTING_SUPPORTED_EXT_LABEL,
  parseExternalCadFileForNesting,
} from './nestingFileLoader';
import {
  fitViewToBBox,
  polylinePointsAttr,
  type MapView,
} from './splitPartsView';

export interface SplitPartsDialogProps {
  doc: CadDocument;
  selectedIds: Set<string>;
  uiLang?: AppLanguage;
  onDownloadBinary: (fileName: string, data: Uint8Array, mime?: string) => void;
  onDownloadText: (fileName: string, content: string, mime?: string) => void;
  /** `fromActiveDrawing: false` when the parts come from a file loaded inside Split Parts (not the open drawing). */
  onOpenDocsAsTabs: (docs: Array<{ doc: CadDocument; fileName: string }>, meta?: { fromActiveDrawing: boolean }) => void;
  onApplyCleanupToActiveDoc: (
    updater: (d: CadDocument) => CadDocument,
    logMsg: string,
    onOutcome?: (applied: boolean) => void,
    /** `recordUsage: false` for edits that do not finish the Split Parts workflow (closing outline gaps). */
    options?: { recordUsage?: boolean },
  ) => void;
  onLog: (lines: string[]) => void;
  onClose: () => void;
}

type StudioTab = 'parts' | 'rules' | 'export';

// Theme-aware high-contrast part palettes (>= 4.5:1 on both Dark #0c0f13 and Light #ffffff canvases)
const PART_COLORS_DARK = [
  '#38bdf8',
  '#4ade80',
  '#fbbf24',
  '#f472b6',
  '#a78bfa',
  '#fb923c',
  '#2dd4bf',
  '#f87171',
  '#818cf8',
  '#a3e635',
];

const PART_COLORS_LIGHT = [
  '#0369a1',
  '#15803d',
  '#b45309',
  '#be185d',
  '#6d28d9',
  '#c2410c',
  '#0f766e',
  '#b91c1c',
  '#4338ca',
  '#4d7c0f',
];

const FREE_FIELD_TOKENS = ['{raw}', '{material}', '{thickness}', '{qty}', '{part}', '{remainder}', '{width}', '{height}'];
const FILENAME_TOKENS = ['{part}', '{material}', '{thickness}', '{qty}', '{index02}', '{source}', '{free}', '{remainder}'];

const SLOT_OPTIONS: Array<{ value: SplitSlotField; labelEn: string; labelDa: string }> = [
  { value: 'partName', labelEn: 'Part Name / Pos', labelDa: 'Emnenavn / Pos' },
  { value: 'material', labelEn: 'Material', labelDa: 'Materiale' },
  { value: 'thickness', labelEn: 'Thickness', labelDa: 'Tykkelse' },
  { value: 'quantity', labelEn: 'Quantity', labelDa: 'Antal' },
  { value: 'freeField', labelEn: 'Free Property Field', labelDa: 'Frit egenskabsfelt' },
  { value: 'ignore', labelEn: 'Ignore', labelDa: 'Ignorér' },
];

const BUILTIN_PROFILE_DA: Record<string, string> = {
  'builtin-smart-auto': 'Auto Smart (DK / EN / DE)',
  'builtin-free-field-only': 'Flyt tekst til frit egenskabsfelt',
  'builtin-clean-delete': 'Ren laserskæring (slet tekst helt)',
  'builtin-block-parts': 'Blok-emner (INSERT + attributter)',
  'builtin-proximity-open': 'Åbne profiler & bukkelinjer',
};

function formatTextActionLabel(action: SplitTextAction, da: boolean): string {
  switch (action) {
    case 'move-to-property':
      return da ? 'Slet & flyt til egenskabsfelt' : 'Delete & move to property';
    case 'delete-only':
      return da ? 'Slet tekst helt' : 'Delete text only';
    case 'move-to-layer':
      return da ? 'Flyt til lag' : 'Move to layer';
    case 'keep':
      return da ? 'Behold tekst' : 'Keep text';
  }
}

function formatMatchReasonLabel(reason: DetectedTextItem['matchReason'], da: boolean): string {
  if (!da) return reason;
  switch (reason) {
    case 'inside': return 'inde i';
    case 'leader': return 'pil';
    case 'nearest': return 'nærmest';
    case 'attrib': return 'attribut';
    case 'stacked': return 'stablet';
    case 'manual': return 'manuel';
    default: return 'fri';
  }
}

function formatFrameReason(frame: DetectedFrameCandidate, da: boolean): string {
  if (!da) return frame.reason;
  switch (frame.reasonCode) {
    case 'border-layer':
      return `Rammelag (${frame.reason.replace(/^Border layer\s*\(|\)$/g, '')})`;
    case 'title-block':
      return 'Tegningshoved';
    case 'parts-list':
      return 'Stykliste';
    case 'sheet-with-title-block':
      return 'Ramme med tegningshoved';
    case 'nested-parts':
      return `Omslutter ${frame.enclosedPartCount} emner med huller`;
    case 'labelled-parts':
      return `Omslutter ${frame.enclosedPartCount} mærkede emner`;
    case 'sparse-layout':
      return `Mulig tegningsramme om ${frame.enclosedPartCount} former`;
    case 'double-border':
      return `Dobbelt tegningsramme om ${frame.enclosedPartCount} emner`;
    case 'manual':
      return 'Ignoreret manuelt';
  }
}

const LAYOUT_STORAGE_KEY = 'desk2d.splitParts.layout';
const DEFAULT_MAP_SHARE = 0.58;
const MIN_MAP_PX = 320;
const MIN_LIST_PX = 400;
const RESIZER_PX = 8;

function readStoredLayout(): { mapShare: number; showCloseUp: boolean } {
  const fallback = { mapShare: DEFAULT_MAP_SHARE, showCloseUp: true };
  try {
    const raw = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as { mapShare?: unknown; showCloseUp?: unknown };
    return {
      mapShare:
        typeof parsed.mapShare === 'number' && parsed.mapShare > 0.1 && parsed.mapShare < 0.9
          ? parsed.mapShare
          : fallback.mapShare,
      showCloseUp: typeof parsed.showCloseUp === 'boolean' ? parsed.showCloseUp : fallback.showCloseUp,
    };
  } catch {
    return fallback;
  }
}

/** Allowed map share range so both the map and the parts list keep a usable minimum width. */
function mapShareBounds(bodyWidth: number): { min: number; max: number } {
  if (!(bodyWidth > 0)) return { min: 0.3, max: 0.75 };
  const min = MIN_MAP_PX / bodyWidth;
  const max = 1 - (MIN_LIST_PX + RESIZER_PX) / bodyWidth;
  return min < max ? { min, max } : { min: 0.5, max: 0.5 };
}

/** Fields where Esc should only end typing (blur), never close the studio. */
function isTextEntryElement(el: Element): boolean {
  if (el instanceof HTMLTextAreaElement) return true;
  if (!(el instanceof HTMLInputElement)) return false;
  return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color'].includes(el.type);
}

function detectLightTheme(): boolean {
  if (typeof document === 'undefined') return false;
  return document.querySelector('.cad-app')?.getAttribute('data-theme') === 'light';
}

/**
 * Re-renders `render()` only when one of `deps` changes. Keeps the heavy parts list out of the
 * per-frame re-render while the map is panned, zoomed or the splitter is dragged.
 */
const RenderGate = React.memo(
  function RenderGate({ render }: { render: () => React.ReactNode; deps: readonly unknown[] }) {
    return <>{render()}</>;
  },
  (prev, next) => prev.deps.length === next.deps.length && prev.deps.every((d, i) => Object.is(d, next.deps[i])),
);

export const SplitPartsDialog: React.FC<SplitPartsDialogProps> = ({
  doc,
  selectedIds,
  uiLang = 'en',
  onDownloadBinary,
  onDownloadText,
  onOpenDocsAsTabs,
  onApplyCleanupToActiveDoc,
  onLog,
  onClose,
}) => {
  const da = uiLang === 'da';
  const canPickFolder = useMemo(() => supportsSaveToDirectoryPicker(), []);
  const isLightTheme = useMemo(() => detectLightTheme(), []);
  const partPalette = isLightTheme ? PART_COLORS_LIGHT : PART_COLORS_DARK;
  const badgeBg = isLightTheme ? 'rgba(255, 255, 255, 0.94)' : 'rgba(15, 23, 42, 0.92)';
  const unassignedColor = isLightTheme ? '#b45309' : '#fbbf24';
  const gapColor = isLightTheme ? '#dc2626' : '#f87171';

  // Dialog focus management (W3C modal dialog pattern)
  const cardRef = useRef<HTMLDivElement>(null);
  const mapCanvasRef = useRef<HTMLDivElement>(null);
  const partCardRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  useEffect(() => {
    const prevFocus = document.activeElement as HTMLElement | null;
    cardRef.current?.focus();
    return () => {
      prevFocus?.focus?.();
    };
  }, []);

  // External dropped/loaded CAD files
  const [externalDocs, setExternalDocs] = useState<Array<{ id: string; fileName: string; doc: CadDocument }>>([]);
  const [activeSourceId, setActiveSourceId] = useState<'active-all' | 'active-selection' | string>(
    selectedIds.size > 0 ? 'active-selection' : 'active-all',
  );
  const [statusNotice, setStatusNotice] = useState<{ level: 'info' | 'warn' | 'error'; text: string } | null>(null);
  // Lines drawn by "Close gaps": kept in scope when splitting a selection, and offered for undo
  /** Closing lines drawn in the active drawing, each with the drawn lines its gap continues (for the Selection scope). */
  const [gapLines, setGapLines] = useState<Array<{ id: string; continues: readonly string[] }>>([]);
  /**
   * Per source, each "Close gaps" not undone yet, newest last: Undo takes out the newest (see splitGapUndoOf). Both
   * active-drawing sources share the drawing, so a Close in one ends the other's dialog Undo (Ctrl+Z still has it).
   */
  const [gapUndo, setGapUndo] = useState<Record<string, SplitGapCloseStep[]>>({});
  /**
   * Sources whose dialog Undo a profile change ended: selecting, saving (as new or over an existing preset), importing or
   * deleting a profile preset is a new starting point (the closing lines stay, Ctrl+Z in the drawing still removes them).
   * Their notice stays, with Undo unavailable and saying why; the next Close starts afresh.
   */
  const [gapUndoEnded, setGapUndoEnded] = useState<Record<string, true>>({});
  const endGapUndoForProfileSwitch = () => {
    setGapUndoEnded((prev) => ({ ...prev, ...Object.fromEntries(Object.keys(gapUndo).map((key) => [key, true as const])) }));
  };
  const forgetGapUndoEnded = (keep: (key: string) => boolean) => {
    setGapUndoEnded((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => keep(key))));
  };
  /** The state a Close left once re-detected, when that came in before the Close's step was recorded. */
  const gapAfterRef = useRef<{ lineIds: readonly string[]; after: SplitGapDialogState } | null>(null);
  // Keyboard users keep their place: after Close the focus moves to the notice's Undo button
  const gapUndoBtnRef = useRef<HTMLButtonElement>(null);
  const focusGapUndoRef = useRef(false);
  // After Undo the Undo button goes away: focus moves to "Close all gaps" once the gaps are reported again
  const closeAllGapsBtnRef = useRef<HTMLButtonElement>(null);
  const focusCloseAllRef = useRef(false);
  useEffect(() => {
    if (!gapUndo || !focusGapUndoRef.current) return;
    focusGapUndoRef.current = false;
    gapUndoBtnRef.current?.focus();
  }, [gapUndo]);
  // After closing (or undoing): the unmerged parts before the change (to move merges, text assignments and part edits
  // to the re-detected parts) and the parts to show
  const gapFollowUpRef = useRef<{
    kind: 'close' | 'undo';
    /** Detection settings when the change was made: a follow-up never applies to parts detected under other settings. */
    profileKey: string;
    ready: (next: SplitAnalysisResult) => boolean;
    partsBefore: SplitPartEntities[];
    showPartIds: string[];
    /** The Close's lines (its Undo step records the state it left). */
    lineIds?: readonly string[];
    /** Close: the detection settings it was made with. */
    settingsAtClose?: Partial<SplitCustomerProfile>;
    /** Undo that puts other detection settings back: the parts to follow are detected with these (once applied). */
    restoredProfileKey?: string;
    /** Undo: the merges as they were and as put back (to follow the selection to the re-opened parts). */
    overridesAtUndo?: SplitManualOverrides;
    restoredOverrides?: SplitManualOverrides;
  } | null>(null);
  const pendingFrameIdsRef = useRef<string[] | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const dragDepthRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const profileImportRef = useRef<HTMLInputElement>(null);

  // Customer profiles (built-in + localStorage persisted custom profiles)
  const [customProfiles, setCustomProfiles] = useState<SplitCustomerProfile[]>(() => readCustomSplitProfiles());
  const [profile, setProfile] = useState<SplitCustomerProfile>(() => createDefaultSplitProfile());
  const [selectedProfileId, setSelectedProfileId] = useState<string>(BUILTIN_SPLIT_PROFILES[0].id);
  const [saveProfileName, setSaveProfileName] = useState('');
  const [showSaveProfileRow, setShowSaveProfileRow] = useState(false);

  // Studio navigation, interactive selection & confirmation guards
  const [activeTab, setActiveTab] = useState<StudioTab>('parts');
  const [overrides, setOverrides] = useState<SplitManualOverrides>({});
  const [partEdits, setPartEdits] = useState<Record<string, SplitPartUserEdit>>({});
  const [autoFrozenOnly, setAutoFrozenOnly] = useState(false);
  const [selectedPartIds, setSelectedPartIds] = useState<Set<string>>(new Set());
  const [expandedPartId, setExpandedPartId] = useState<string | null>(null);
  const [reassigningTextId, setReassigningTextId] = useState<string | null>(null);
  const [showUnassignedDrawer, setShowUnassignedDrawer] = useState(true);
  const sheetNotesButtonRef = useRef<HTMLButtonElement>(null);
  const [confirmClosePending, setConfirmClosePending] = useState(false);
  const [confirmCleanPending, setConfirmCleanPending] = useState(false);
  const [pendingFolderSave, setPendingFolderSave] = useState<{
    dirHandle: BrowserDirectoryHandle;
    batch: SplitBatchExportOutput;
    enabledSnapshot: ResolvedSplitPartForExport[];
    existingNames: string[];
  } | null>(null);

  // Visual map viewport state. `mapView === null` means "fit all parts" (re-fits automatically on resize).
  const [showTextLinks, setShowTextLinks] = useState(true);
  const [mapSize, setMapSize] = useState<{ w: number; h: number }>({ w: 640, h: 480 });
  const [mapView, setMapView] = useState<MapView | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const panDragRef = useRef<{ pointerId: number; startX: number; startY: number; view: MapView; moved: boolean } | null>(null);
  const pendingViewRef = useRef<MapView | null>(null);
  const viewRafRef = useRef<number | null>(null);
  // Parts the view is currently framed on; re-framed when the canvas resizes until the user pans/zooms by hand
  const framedIdsRef = useRef<string[] | null>(null);
  // A selection made by a plain click follows ↑/↓ (single-select list); one built with Space/Ctrl stays put
  const selectionFollowsFocusRef = useRef(true);
  const [framedIds, setFramedIdsState] = useState<string[] | null>(null);
  const setFramedIds = useCallback((ids: string[] | null) => {
    const cur = framedIdsRef.current;
    if (cur === ids) return;
    // Same parts again (e.g. re-framing on resize): keep the old array so nothing re-renders
    if (cur && ids && cur.length === ids.length && cur.every((id, i) => id === ids[i])) return;
    framedIdsRef.current = ids;
    setFramedIdsState(ids);
  }, []);
  // The part the user is looking at (list row, keyboard navigation or map click) — framed and highlighted on the map
  const [focusedPartId, setFocusedPartId] = useState<string | null>(null);

  // Studio layout: resizable map/list split + close-up panel (per-viewer convenience, remembered locally)
  const initialLayout = useMemo(() => readStoredLayout(), []);
  const bodyRef = useRef<HTMLDivElement>(null);
  const [mapShare, setMapShare] = useState(initialLayout.mapShare);
  const [bodyWidth, setBodyWidth] = useState(0);
  const [isResizing, setIsResizing] = useState(false);
  // Splitter drags are coalesced to one layout update per animation frame
  const pendingShareRef = useRef<number | null>(null);
  const shareRafRef = useRef<number | null>(null);
  const flushPendingShare = useCallback(() => {
    if (shareRafRef.current !== null) {
      cancelAnimationFrame(shareRafRef.current);
      shareRafRef.current = null;
    }
    if (pendingShareRef.current !== null) {
      setMapShare(pendingShareRef.current);
      pendingShareRef.current = null;
    }
  }, []);
  const endResize = useCallback(() => {
    flushPendingShare();
    setIsResizing(false);
  }, [flushPendingShare]);
  useEffect(() => () => {
    if (shareRafRef.current !== null) cancelAnimationFrame(shareRafRef.current);
  }, []);
  const [showCloseUp, setShowCloseUp] = useState(initialLayout.showCloseUp);

  // Resolve active working document & scope
  const activeExtDoc = useMemo(
    () => externalDocs.find((e) => e.id === activeSourceId) ?? null,
    [activeSourceId, externalDocs],
  );
  const workingDoc = activeExtDoc ? activeExtDoc.doc : doc;
  const scopedEntityIds = useMemo(() => {
    if (activeExtDoc) return undefined;
    if (activeSourceId === 'active-selection' && selectedIds.size > 0) {
      return [...selectedIds, ...gapLines.filter((g) => g.continues.some((id) => selectedIds.has(id))).map((g) => g.id)];
    }
    return undefined;
  }, [activeExtDoc, activeSourceId, gapLines, selectedIds]);

  const allProfiles = useMemo(
    () => [...BUILTIN_SPLIT_PROFILES, ...customProfiles],
    [customProfiles],
  );

  const selectedPreset = useMemo(
    () => allProfiles.find((p) => p.id === selectedProfileId) ?? null,
    [allProfiles, selectedProfileId],
  );

  const isProfileModified = useMemo(() => {
    if (!selectedPreset) return false;
    const stripMeta = (p: SplitCustomerProfile) => {
      const { id: _id, name: _n, description: _d, builtIn: _b, ...rest } = p;
      return JSON.stringify(rest);
    };
    return stripMeta(profile) !== stripMeta(selectedPreset);
  }, [profile, selectedPreset]);

  const hasUnsavedOverrides = useMemo(() => {
    if (autoFrozenOnly) return false;
    const hasMerges = (overrides.mergedGroups?.length ?? 0) > 0;
    const hasTextAssigns = Object.keys(overrides.textAssignments ?? {}).length > 0;
    const hasFrameOv = Object.keys(overrides.frameIgnoreOverrides ?? {}).length > 0;
    const hasEdits = Object.keys(partEdits).length > 0;
    return hasMerges || hasTextAssigns || hasFrameOv || hasEdits;
  }, [autoFrozenOnly, overrides, partEdits]);

  const requestClose = useCallback(
    () => {
      if (hasUnsavedOverrides || isProfileModified) {
        setConfirmClosePending(true);
        return;
      }
      onClose();
    },
    [hasUnsavedOverrides, isProfileModified, onClose],
  );

  // Reset overrides when switching source document
  const switchSource = useCallback((nextId: string) => {
    setActiveSourceId(nextId);
    // Closing lines drawn for the selection stay part of it (they are in the drawing), and their Undo stays available
    // when you come back to that source
    gapFollowUpRef.current = null;
    focusCloseAllRef.current = false;
    setOverrides({});
    setPartEdits({});
    setAutoFrozenOnly(false);
    setSelectedPartIds(new Set());
    selectionFollowsFocusRef.current = true;
    setExpandedPartId(null);
    setReassigningTextId(null);
    setConfirmClosePending(false);
    setConfirmCleanPending(false);
    setPendingFolderSave(null);
    setFramedIds(null);
    setMapView(null);
    setFocusedPartId(null);
  }, [setFramedIds]);

  // Memoize geometry/text analysis ONLY on detection/association/parsing profile fields
  // (typing in Tab 3 filename/freeField templates NEVER re-runs geometry extraction!)
  const analysisProfileKey = useMemo(() => getSplitAnalysisProfileKey(profile), [profile]);
  const analysisProfileRef = useRef(profile);
  analysisProfileRef.current = profile;

  const analysis = useMemo(
    () =>
      analyzeSplitParts(workingDoc, analysisProfileRef.current, {
        entityIds: scopedEntityIds,
        overrides,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [analysisProfileKey, overrides, scopedEntityIds, workingDoc],
  );

  /** The detected parts of a drawing without the user's merges (to follow parts across a re-detection). */
  const unmergedPartsOf = (d: CadDocument, scope: readonly string[] | undefined): SplitPartEntities[] =>
    analyzeSplitParts(d, analysisProfileRef.current, {
      entityIds: scope,
      overrides: overrides.frameIgnoreOverrides ? { frameIgnoreOverrides: overrides.frameIgnoreOverrides } : undefined,
    }).parts.map((p) => ({
      id: p.id,
      entityIds: p.entityIds,
      bbox: p.bbox,
    }));

  const resolvedParts = useMemo(
    () => resolveSplitPartsForExport(workingDoc, analysis, profile, partEdits),
    [analysis, partEdits, profile, workingDoc],
  );

  const enabledParts = useMemo(
    () => resolvedParts.filter((r) => r.enabled),
    [resolvedParts],
  );

  const textById = useMemo(() => {
    const map = new Map<string, DetectedTextItem>();
    for (const t of analysis.texts) map.set(t.id, t);
    return map;
  }, [analysis.texts]);

  const unassignedTexts = useMemo(
    () => analysis.unassignedTextIds.map((id) => textById.get(id)).filter((t): t is DetectedTextItem => Boolean(t)),
    [analysis.unassignedTextIds, textById],
  );

  // Escape key & modal Tab focus-trap handling (W3C ARIA dialog pattern)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Tab' && cardRef.current) {
        const focusable = Array.from(
          cardRef.current.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        ).filter((el) => el.offsetParent !== null || el instanceof SVGElement);
        if (focusable.length === 0) {
          e.preventDefault();
          cardRef.current.focus();
          return;
        }
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (!active || !cardRef.current.contains(active)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
          return;
        }
        if (e.shiftKey && (active === first || active === cardRef.current)) {
          e.preventDefault();
          last.focus();
          return;
        }
        if (!e.shiftKey && active === last) {
          e.preventDefault();
          first.focus();
          return;
        }
        return;
      }

      if (e.key === 'Escape') {
        if (e.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        if (reassigningTextId) {
          setReassigningTextId(null);
          return;
        }
        if (pendingFolderSave) {
          setPendingFolderSave(null);
          return;
        }
        if (confirmCleanPending) {
          setConfirmCleanPending(false);
          return;
        }
        if (confirmClosePending) {
          setConfirmClosePending(false);
          return;
        }
        // Step back one level at a time: leave a text field first, then the zoomed/part view, then close
        const active = document.activeElement as HTMLElement | null;
        if (active && cardRef.current?.contains(active) && isTextEntryElement(active)) {
          const row = active.closest<HTMLElement>('.split-part-card');
          active.blur();
          (row ?? cardRef.current)?.focus({ preventScroll: true });
          return;
        }
        if (escapeStepRef.current()) return;
        requestClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [confirmCleanPending, confirmClosePending, pendingFolderSave, reassigningTextId, requestClose]);

  // Esc while zoomed in or with a part in focus returns to the overview of all parts (set after the map helpers exist)
  const escapeStepRef = useRef<() => boolean>(() => false);

  // Track the real map canvas size so the SVG viewBox always matches its aspect ratio (no letterboxing,
  // exact pixel <-> world mapping for zoom-to-part, wheel-zoom-to-cursor and drag-pan).
  useEffect(() => {
    const el = mapCanvasRef.current;
    if (!el) return;
    const update = () => {
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      setMapSize((prev) =>
        Math.abs(prev.w - r.width) < 0.5 && Math.abs(prev.h - r.height) < 0.5 ? prev : { w: r.width, h: r.height },
      );
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const update = () => setBodyWidth(el.getBoundingClientRect().width);
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const shareBounds = mapShareBounds(bodyWidth);
  const effectiveMapShare = Math.max(shareBounds.min, Math.min(shareBounds.max, mapShare));

  useEffect(() => {
    if (isResizing) return;
    try {
      window.localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify({ mapShare, showCloseUp }));
    } catch {
      // Storage unavailable (private mode / blocked): layout simply is not remembered
    }
  }, [isResizing, mapShare, showCloseUp]);

  // Fit-all view of every detected part/frame/text, and zoom limits relative to it
  const fitAllView = useMemo(
    () => fitViewToBBox(analysis.worldBBox, mapSize.w, mapSize.h, Math.max(16, Math.min(mapSize.w, mapSize.h) * 0.05)),
    [analysis.worldBBox, mapSize.h, mapSize.w],
  );

  // Visual SVG map viewBox computation
  const mapGeometry = useMemo(() => {
    const view = mapView ?? fitAllView;
    const vw = mapSize.w * view.upp;
    const vh = mapSize.h * view.upp;
    const vx = view.cx - vw / 2;
    const vy = -view.cy - vh / 2;
    return {
      viewBox: `${vx} ${vy} ${vw} ${vh}`,
      view,
      vx,
      vy,
      vw,
      vh,
      // Constant on-screen badge/label sizes (px) regardless of zoom; strokes use vector-effect="non-scaling-stroke"
      // so pan/zoom never rewrites per-polyline stroke attributes
      fontUnit: view.upp * 15,
      minUpp: fitAllView.upp / 20000,
      maxUpp: fitAllView.upp * 8,
      fitAll: fitAllView,
    };
  }, [fitAllView, mapSize.h, mapSize.w, mapView]);

  const mapGeomRef = useRef(mapGeometry);
  mapGeomRef.current = mapGeometry;
  // Nothing to zoom while no parts are detected (the map shows the empty state)
  const hasPartsRef = useRef(false);
  hasPartsRef.current = analysis.parts.length > 0;

  // Coalesce high-frequency pan/zoom updates into one React render per animation frame
  const scheduleMapView = useCallback((next: MapView) => {
    setFramedIds(null);
    pendingViewRef.current = next;
    if (viewRafRef.current !== null) return;
    viewRafRef.current = requestAnimationFrame(() => {
      viewRafRef.current = null;
      const v = pendingViewRef.current;
      pendingViewRef.current = null;
      if (!v) return;
      // Exactly back at the overview (e.g. "+" then "−"): treat it as all parts, so no stale "Zoomed in" chip.
      // The tolerance only absorbs floating-point error, so slow wheel/trackpad zoom still leaves the overview.
      const fit = mapGeomRef.current.fitAll;
      const atOverview = Math.abs(v.upp - fit.upp) <= fit.upp * 1e-6 &&
        Math.abs(v.cx - fit.cx) <= fit.upp * 1e-3 && Math.abs(v.cy - fit.cy) <= fit.upp * 1e-3;
      setMapView(atOverview ? null : v);
    });
  }, [setFramedIds]);

  useEffect(() => () => {
    if (viewRafRef.current !== null) cancelAnimationFrame(viewRafRef.current);
  }, []);

  /** Zoom by `factor` (>1 = in) keeping the world point under canvas pixel (px, py) fixed. */
  const zoomMapAt = useCallback((factor: number, px: number, py: number) => {
    if (!hasPartsRef.current) return;
    const g = mapGeomRef.current;
    const base = pendingViewRef.current ?? g.view;
    const w = g.vw / g.view.upp;
    const h = g.vh / g.view.upp;
    const nextUpp = Math.max(g.minUpp, Math.min(g.maxUpp, base.upp / factor));
    if (Math.abs(nextUpp - base.upp) <= base.upp * 1e-9) return;
    const wx = base.cx + (px - w / 2) * base.upp;
    const wy = base.cy - (py - h / 2) * base.upp;
    scheduleMapView({
      cx: wx - (px - w / 2) * nextUpp,
      cy: wy + (py - h / 2) * nextUpp,
      upp: nextUpp,
    });
  }, [scheduleMapView]);

  // Non-passive wheel listener for smooth cursor-centered zoom on the SVG map (trackpad-friendly, proportional to delta)
  useEffect(() => {
    const el = mapCanvasRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? rect.height : 1;
      const delta = Math.max(-240, Math.min(240, e.deltaY * unit));
      zoomMapAt(Math.exp(-delta * 0.0018), e.clientX - rect.left, e.clientY - rect.top);
      // Zooming mid-drag: continue the pan from the zoomed view instead of snapping back on the next move
      const drag = panDragRef.current;
      if (drag && pendingViewRef.current) {
        drag.view = pendingViewRef.current;
        drag.startX = e.clientX;
        drag.startY = e.clientY;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomMapAt]);

  const partById = useMemo(() => {
    const m = new Map<string, (typeof analysis.parts)[number]>();
    for (const p of analysis.parts) m.set(p.id, p);
    return m;
  }, [analysis.parts]);

  /** Frame the map on the union bbox of the given parts, leaving generous context around them. */
  const frameMapOnParts = useCallback((ids: Iterable<string>) => {
    const idList = Array.from(ids);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const id of idList) {
      const p = partById.get(id);
      if (!p) continue;
      if (p.bbox.minX < minX) minX = p.bbox.minX;
      if (p.bbox.minY < minY) minY = p.bbox.minY;
      if (p.bbox.maxX > maxX) maxX = p.bbox.maxX;
      if (p.bbox.maxY > maxY) maxY = p.bbox.maxY;
      for (const gap of p.openOutline?.gaps ?? []) {
        for (const q of [gap.from, gap.to]) {
          minX = Math.min(minX, q.x);
          minY = Math.min(minY, q.y);
          maxX = Math.max(maxX, q.x);
          maxY = Math.max(maxY, q.y);
        }
      }
    }
    if (!Number.isFinite(minX)) return;
    const g = mapGeomRef.current;
    const w = g.vw / g.view.upp;
    const h = g.vh / g.view.upp;
    // Reserve a strip at the top for the "Viewing part" chip so it never covers the framed part
    const chipStrip = 44;
    const margin = Math.max(32, Math.min(w, h - chipStrip) * 0.16);
    const fitted = fitViewToBBox({ minX, minY, maxX, maxY }, w, Math.max(32, h - chipStrip), margin);
    const upp = Math.max(g.minUpp, Math.min(g.maxUpp, fitted.upp));
    pendingViewRef.current = null;
    setFramedIds(idList.filter((id) => partById.has(id)));
    setMapView({ cx: fitted.cx, cy: fitted.cy + (chipStrip / 2) * upp, upp });
  }, [partById, setFramedIds]);

  // Keep a framed part fully in view when the canvas changes size (close-up panel opening, splitter drag, window resize)
  useEffect(() => {
    if (framedIdsRef.current) frameMapOnParts(framedIdsRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapSize.h, mapSize.w]);

  const showAllParts = useCallback(() => {
    pendingViewRef.current = null;
    panDragRef.current = null;
    setIsPanning(false);
    setFramedIds(null);
    setFocusedPartId(null);
    setMapView(null);
  }, [setFramedIds]);

  /** Frame the map closely on the given gaps of a part (with some of the outline around them) and show that part. */
  const frameMapOnGaps = useCallback((partId: string, gaps: readonly OutlineGap[]) => {
    const part = partById.get(partId);
    if (!part || gaps.length === 0) return;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const gap of gaps) {
      for (const p of [gap.from, gap.to]) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
      }
    }
    const span = Math.max(part.bbox.maxX - part.bbox.minX, part.bbox.maxY - part.bbox.minY);
    const context = Math.max(span * 0.04, ...gaps.map((gap) => gap.length * 30));
    const g = mapGeomRef.current;
    const w = g.vw / g.view.upp;
    const h = g.vh / g.view.upp;
    const chipStrip = 44;
    const fitted = fitViewToBBox(
      { minX: minX - context, minY: minY - context, maxX: maxX + context, maxY: maxY + context },
      w,
      Math.max(32, h - chipStrip),
      24,
    );
    const upp = Math.max(g.minUpp, Math.min(g.maxUpp, fitted.upp));
    pendingViewRef.current = null;
    setFramedIds(null);
    setFocusedPartId(partId);
    setMapView({ cx: fitted.cx, cy: fitted.cy + (chipStrip / 2) * upp, upp });
  }, [partById, setFramedIds]);

  const formatGapWidth = (len: number) => {
    const units = workingDoc.settings.units;
    return units === 'mm'
      ? `${len.toFixed(2)} mm`
      : `${len.toFixed(units === 'm' ? 5 : 4)} ${units} (${gapLengthToMm(workingDoc, len).toFixed(2)} mm)`;
  };
  /** Per-part warning: how wide the gaps are and what happens to the holes inside while the outline is open. */
  const describeOpenOutline = (part: DetectedSplitPart): string => {
    const gaps = part.openOutline?.gaps ?? [];
    const holes = part.openOutline?.enclosedPartIds.length ?? 0;
    const widest = Math.max(...gaps.map((gap) => gap.length));
    const what = gaps.length === 1
      ? (da ? `mellemrum ${formatGapWidth(widest)}` : `gap ${formatGapWidth(widest)}`)
      : (da ? `${gaps.length} mellemrum, op til ${formatGapWidth(widest)}` : `${gaps.length} gaps, up to ${formatGapWidth(widest)}`);
    const effect = holes > 0
      ? (da
        ? `${holes} ${holes === 1 ? 'hul' : 'huller'} indeni eksporteres som ${holes === 1 ? 'separat emne' : 'separate emner'}`
        : `${holes} ${holes === 1 ? 'hole' : 'holes'} inside ${holes === 1 ? 'is' : 'are'} exported as ${holes === 1 ? 'a separate part' : 'separate parts'}`)
      : (da ? 'ikke en lukket skærekontur' : 'not a closed cutting contour');
    // An open slot or cutout inside a closed plate: the part's own outline is closed, the contour inside it is not
    if (part.openOutline?.insideClosedOutline) {
      return da ? `Indre kontur ikke lukket (${what}) — ${effect}` : `Contour inside not closed (${what}) — ${effect}`;
    }
    return da ? `Kontur ikke lukket (${what}) — ${effect}` : `Outline not closed (${what}) — ${effect}`;
  };

  /**
   * "Close gaps": draws a straight LINE across exactly the reported gaps of these parts (on the outline's layer), in the
   * active drawing (undoable) or in the loaded file. Detection then runs again and the holes belong to the plate.
   */
  const closeOutlineGapsOf = (parts: readonly DetectedSplitPart[]) => {
    const withGaps = parts.filter((p) => p.openOutline && p.openOutline.gaps.length > 0);
    const gaps = withGaps.flatMap((p) => p.openOutline?.gaps ?? []);
    if (gaps.length === 0) return;
    const lines = outlineGapLines(workingDoc, gaps);
    const ids = lines.map((l) => l.id);
    // One line per distinct gap, in order (see outlineGapLines)
    const distinctGaps = gaps.filter((gap, i) => gaps.findIndex((g) => g.id === gap.id) === i);
    const idSet = new Set(ids);
    const n = ids.length;
    const sourceId = activeSourceId;
    // Undo of this Close puts back exactly this state (the drawing is then as it is now)
    const settingsAtClose = splitAnalysisSettingsOf(profile);
    const before: SplitGapDialogState = { overrides, partEdits, analysisSettings: settingsAtClose };
    gapFollowUpRef.current = {
      kind: 'close',
      profileKey: analysisProfileKey,
      ready: (next) => splitGapLinesDetected(next, idSet),
      partsBefore: unmergedPartsOf(workingDoc, scopedEntityIds),
      showPartIds: withGaps.map((p) => p.id),
      lineIds: ids,
      settingsAtClose,
    };
    const startsAfresh = Boolean(gapUndoEnded[sourceId]);
    const applied = () => {
      setStatusNotice(null);
      focusGapUndoRef.current = true;
      forgetGapUndoEnded((key) => key !== sourceId && !(sourceId.startsWith('active-') && key.startsWith('active-')));
      const early = gapAfterRef.current?.lineIds === ids ? gapAfterRef.current.after : null;
      if (early) gapAfterRef.current = null;
      setGapUndo((prev) => {
        const next = { ...prev };
        if (sourceId.startsWith('active-')) for (const key of Object.keys(next)) if (key.startsWith('active-') && key !== sourceId) delete next[key];
        next[sourceId] = [...(startsAfresh ? [] : (next[sourceId] ?? [])), { lineIds: ids, before, after: early }];
        return next;
      });
    };
    // `continues`: the drawn lines the gap's ends belong to (a gap to a corner lists only the loose end's line, which must
    // be in the selection for the outline to be found at all)
    if (!activeExtDoc) setGapLines((prev) => [...prev, ...ids.map((id, i) => ({ id, continues: distinctGaps[i]?.entityIds ?? [] }))]);
    if (activeExtDoc) {
      setExternalDocs((prev) => prev.map((x) => (x.id === activeExtDoc.id ? { ...x, doc: { ...x.doc, entities: [...x.doc.entities, ...lines] } } : x)));
      applied();
      return;
    }
    onApplyCleanupToActiveDoc(
      (cur) => (cur.entities.some((e) => idSet.has(e.id)) ? cur : { ...cur, entities: [...cur.entities, ...lines] }),
      `SPLITPARTS: Closed ${n} outline gap(s) with straight line(s).`,
      (ok) => {
        if (ok) {
          applied();
          return;
        }
        gapFollowUpRef.current = null;
        setGapLines((prev) => prev.filter((g) => !idSet.has(g.id)));
        setStatusNotice({
          level: 'error',
          text: da
            ? 'Kunne ikke lukke mellemrummene: Skift til Model Space uden aktiv Trace først.'
            : 'Could not close the gaps: Switch to Model Space with no active Trace overlay first.',
        });
      },
      { recordUsage: false },
    );
  };

  /**
   * Takes the closing lines of the last "Close gaps" out again and puts back exactly the merges, texts, names and settings
   * from just before it (also reverting changes made since, which the notice says before the click).
   */
  const undoGapClose = () => {
    const sourceId = activeSourceId;
    if (gapUndoEnded[sourceId]) return;
    const steps = gapUndo[sourceId] ?? [];
    const plan = splitGapUndoOf(steps, { overrides, partEdits, analysisSettings: splitAnalysisSettingsOf(profile) });
    if (!plan) return;
    // Detection settings changed since the Close go back too (export settings such as templates stay)
    const restoredSettings = plan.restore.analysisSettings;
    const restoredProfileKey = restoredSettings ? getSplitAnalysisProfileKey({ ...profile, ...restoredSettings }) : analysisProfileKey;
    const restoresSettings = restoredSettings !== undefined && restoredProfileKey !== analysisProfileKey;
    const idSet = new Set(plan.lineIds);
    const strip = (d: CadDocument): CadDocument => ({ ...d, entities: d.entities.filter((e) => !idSet.has(e.id)) });
    gapFollowUpRef.current = {
      kind: 'undo',
      profileKey: analysisProfileKey,
      // The re-opened parts are detected with the settings put back (in the active drawing they apply a render after
      // the lines are out; the follow-up waits for them)
      restoredProfileKey: restoresSettings ? restoredProfileKey : undefined,
      ready: (next) => !splitGapLinesDetected(next, idSet),
      partsBefore: unmergedPartsOf(workingDoc, scopedEntityIds),
      showPartIds: analysis.parts.filter((p) => p.entityIds.some((id) => idSet.has(id))).map((p) => p.id),
      overridesAtUndo: overrides,
      restoredOverrides: plan.restore.overrides,
    };
    const done = () => {
      focusCloseAllRef.current = steps.length <= 1 && document.activeElement === gapUndoBtnRef.current;
      // A notice about a change Undo reverts (e.g. "Merged 2 parts") would be stale
      setStatusNotice(null);
      setOverrides(plan.restore.overrides);
      setPartEdits({ ...plan.restore.partEdits });
      if (restoresSettings) setProfile((prev) => ({ ...prev, ...restoredSettings }));
      setGapUndo((prev) => {
        const next = { ...prev };
        const rest = (next[sourceId] ?? []).slice(0, -1);
        if (rest.length > 0) next[sourceId] = rest;
        else delete next[sourceId];
        return next;
      });
      setGapLines((prev) => prev.filter((g) => !idSet.has(g.id)));
    };
    if (activeExtDoc) {
      setExternalDocs((prev) => prev.map((x) => (x.id === activeExtDoc.id ? { ...x, doc: strip(x.doc) } : x)));
      done();
      return;
    }
    onApplyCleanupToActiveDoc(
      strip,
      `SPLITPARTS: Removed ${idSet.size} outline gap closing line(s).`,
      (ok) => {
        if (ok) {
          done();
          return;
        }
        gapFollowUpRef.current = null;
        setStatusNotice({
          level: 'error',
          text: da
            ? 'Kunne ikke fortryde: Skift til Model Space uden aktiv Trace først (eller brug Ctrl+Z).'
            : 'Could not undo: Switch to Model Space with no active Trace overlay first (or use Ctrl+Z).',
        });
      },
      { recordUsage: false },
    );
  };

  // Once detection has run on the changed drawing: after a Close, move merges, text assignments, part edits and the
  // selection to the re-detected parts (an open plate gets a new id when it closes); after an Undo (which put back the
  // state from before the Close) only the selection follows. Then show the changed parts
  useEffect(() => {
    const followUp = gapFollowUpRef.current;
    if (!followUp) return;
    // The state a Close left, for its Undo to tell whether anything was changed since
    const recordAfter = (lineIds: readonly string[], after: SplitGapDialogState) => {
      gapAfterRef.current = { lineIds, after };
      setGapUndo((prev) => {
        const key = Object.keys(prev).find((k) => prev[k].some((s) => s.lineIds === lineIds));
        if (!key) return prev;
        return { ...prev, [key]: prev[key].map((s) => (s.lineIds === lineIds ? { ...s, after } : s)) };
      });
    };
    const wantedKey = followUp.restoredProfileKey ?? followUp.profileKey;
    if (wantedKey !== analysisProfileKey) {
      // An Undo whose settings are still to be applied (lines already out): wait for them
      if (followUp.restoredProfileKey && analysisProfileKey === followUp.profileKey) return;
      gapFollowUpRef.current = null;
      focusCloseAllRef.current = false;
      // Settings changed before the re-detection came in: nothing was moved, so the Close left its own state, with the
      // settings it was made with (the change since then is the user's, and Undo says it reverts it)
      if (followUp.kind === 'close' && followUp.lineIds) {
        recordAfter(followUp.lineIds, { overrides, partEdits, analysisSettings: followUp.settingsAtClose });
      }
      return;
    }
    if (!followUp.ready(analysis)) return;
    gapFollowUpRef.current = null;
    const partsNow = unmergedPartsOf(workingDoc, scopedEntityIds);
    let mapIds: (id: string) => string[];
    if (followUp.kind === 'undo') {
      // The state from before the Close is back: only the selection, the open card and the parts shown follow
      mapIds = splitGapUndoPartIds(followUp.partsBefore, partsNow, followUp.overridesAtUndo ?? {}, followUp.restoredOverrides ?? {});
    } else {
      const remap = remapSplitStateToRedetectedParts(followUp.partsBefore, partsNow, overrides, partEdits);
      mapIds = (id) => [remap.partIdMap.get(id) ?? id];
      const keepsOverrides = (overrides.mergedGroups?.length ?? 0) > 0 || Object.keys(overrides.textAssignments ?? {}).length > 0;
      if (keepsOverrides) setOverrides(remap.overrides);
      setPartEdits(remap.partEdits);
      if (followUp.lineIds) {
        recordAfter(followUp.lineIds, {
          overrides: keepsOverrides ? remap.overrides : overrides,
          partEdits: remap.partEdits,
          analysisSettings: splitAnalysisSettingsOf(profile),
        });
      }
    }
    setSelectedPartIds((prev) => new Set([...prev].flatMap(mapIds)));
    setExpandedPartId((prev) => (prev ? mapIds(prev)[0] : prev));
    const shown = [...new Set(followUp.showPartIds.flatMap(mapIds))];
    if (shown.length > 0) {
      setFocusedPartId(shown[0]);
      pendingFrameIdsRef.current = shown;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis]);
  useEffect(() => {
    if (!focusCloseAllRef.current || gapFollowUpRef.current) return;
    focusCloseAllRef.current = false;
    closeAllGapsBtnRef.current?.focus();
  });
  // Frame the changed parts once they are on the map (after a remapped merge the merged part is detected one pass later)
  useEffect(() => {
    const ids = pendingFrameIdsRef.current;
    if (!ids || !ids.every((id) => partById.has(id))) return;
    pendingFrameIdsRef.current = null;
    frameMapOnParts(ids);
  }, [frameMapOnParts, partById]);

  // The "Closed … gaps" notice of this source: what its Undo takes out, and whether it also reverts later changes
  const gapUndoSteps = useMemo(() => gapUndo[activeSourceId] ?? [], [gapUndo, activeSourceId]);
  const gapUndoPlan = useMemo(
    () => splitGapUndoOf(gapUndoSteps, { overrides, partEdits, analysisSettings: splitAnalysisSettingsOf(profile) }),
    [gapUndoSteps, overrides, partEdits, profile],
  );
  const gapUndoText = (() => {
    if (!gapUndoPlan) return '';
    const total = gapUndoSteps.reduce((sum, s) => sum + s.lineIds.length, 0);
    const lastN = gapUndoPlan.lineIds.length;
    const fileName = activeExtDoc?.fileName;
    // Undo ended by a profile switch: the notice says only what was closed (the bold line says why Undo is unavailable
    // and points to Ctrl+Z), never what Undo would do
    const ended = Boolean(gapUndoEnded[activeSourceId]);
    if (ended) {
      return fileName
        ? (da
          ? `Lukket ${total} mellemrum med ${total === 1 ? 'en ret linje' : 'rette linjer'} i ${fileName} — ${total === 1 ? 'den kommer' : 'de kommer'} med i eksporten.`
          : `Closed ${total} ${total === 1 ? 'gap' : 'gaps'} with straight ${total === 1 ? 'line' : 'lines'} in ${fileName} — ${total === 1 ? 'it is' : 'they are'} included in the export.`)
        : (da
          ? `Lukket ${total} mellemrum med ${total === 1 ? 'en ret linje' : 'rette linjer'} i tegningen — ${total === 1 ? 'den kommer' : 'de kommer'} med i eksporten.`
          : `Closed ${total} ${total === 1 ? 'gap' : 'gaps'} with straight ${total === 1 ? 'line' : 'lines'} in the drawing — ${total === 1 ? 'it is' : 'they are'} included in the export.`);
    }
    const closed = fileName
      ? (da
        ? `Lukket ${total} mellemrum med ${total === 1 ? 'en ret linje' : 'rette linjer'} i ${fileName} — ${total === 1 ? 'den kommer' : 'de kommer'} med i eksporten.`
        : `Closed ${total} ${total === 1 ? 'gap' : 'gaps'} with straight ${total === 1 ? 'line' : 'lines'} in ${fileName} — ${total === 1 ? 'it is' : 'they are'} included in the export.`)
      : (da
        ? `Lukket ${total} mellemrum med ${total === 1 ? 'en ret linje' : 'rette linjer'} i tegningen — ${total === 1 ? 'den kommer' : 'de kommer'} med i eksporten (Ctrl+Z i tegningen fortryder også, når Opdel emner er lukket).`
        : `Closed ${total} ${total === 1 ? 'gap' : 'gaps'} with straight ${total === 1 ? 'line' : 'lines'} in the drawing — ${total === 1 ? 'it is' : 'they are'} included in the export (Ctrl+Z in the drawing also undoes it once Split Parts is closed).`);
    if (gapUndoSteps.length < 2) return closed;
    return da
      ? `${closed} Fortryd fjerner den seneste lukning (${lastN} ${lastN === 1 ? 'linje' : 'linjer'}).`
      : `${closed} Undo takes out the latest close (${lastN} ${lastN === 1 ? 'line' : 'lines'}).`;
  })();
  const openOutlineParts = analysis.parts.filter((p) => p.openOutline);
  const openOutlineGapCount = openOutlineParts.reduce((sum, p) => sum + (p.openOutline?.gaps.length ?? 0), 0);
  const openOutlineHoleCount = openOutlineParts.reduce((sum, p) => sum + (p.openOutline?.enclosedPartIds.length ?? 0), 0);
  const showOpenOutlines = () => {
    if (openOutlineParts.length === 1) frameMapOnGaps(openOutlineParts[0].id, openOutlineParts[0].openOutline?.gaps ?? []);
    else frameMapOnParts(openOutlineParts.map((p) => p.id));
  };

  escapeStepRef.current = () => {
    // A focus id whose part no longer exists (e.g. after a detection change) is nothing to step back from
    if (!(focusedPartId && partById.has(focusedPartId)) && !mapView) return false;
    showAllParts();
    return true;
  };

  // Pre-built SVG point strings per part: pan/zoom only changes the viewBox, never rebuilds geometry strings
  const partPointAttrs = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const p of analysis.parts) {
      const arr: string[] = [];
      for (const pl of p.previewPolylines) arr.push(pl.length < 2 ? '' : polylinePointsAttr(pl));
      m.set(p.id, arr);
    }
    return m;
  }, [analysis.parts]);

  // Load external CAD files (drag-and-drop or file picker)
  const loadExternalFiles = useCallback(async (files: File[]) => {
    if (files.length === 0) return;
    const loaded: Array<{ id: string; fileName: string; doc: CadDocument }> = [];
    const errors: string[] = [];
    for (const file of files) {
      try {
        const res = await parseExternalCadFileForNesting(file, doc.settings.units);
        if (!res.ok) {
          errors.push(`${file.name}: ${res.error}`);
          continue;
        }
        loaded.push({
          id: `ext-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          fileName: file.name,
          doc: res.doc,
        });
      } catch (err) {
        errors.push(`${file.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (loaded.length > 0) {
      setExternalDocs((prev) => [...prev, ...loaded]);
      switchSource(loaded[0].id);
      setStatusNotice({
        level: errors.length > 0 ? 'warn' : 'info',
        text: da
          ? `Indlæste ${loaded.length} fil(er)${errors.length > 0 ? ` (${errors.length} fejlede)` : ''}.`
          : `Loaded ${loaded.length} file(s)${errors.length > 0 ? ` (${errors.length} failed)` : ''}.`,
      });
    } else if (errors.length > 0) {
      setStatusNotice({ level: 'error', text: errors[0] });
    }
  }, [da, doc.settings.units, switchSource]);

  const updateProfile = useCallback((patch: Partial<SplitCustomerProfile>) => {
    setProfile((prev) => ({ ...prev, ...patch }));
  }, []);

  const updatePartEdit = useCallback((partId: string, patch: Partial<SplitPartUserEdit>) => {
    setConfirmClosePending(false);
    setAutoFrozenOnly(false);
    setPartEdits((prev) => ({
      ...prev,
      [partId]: { ...(prev[partId] ?? {}), ...patch },
    }));
  }, []);

  // Profile management
  const handleSelectProfile = (id: string) => {
    const found = allProfiles.find((p) => p.id === id);
    if (!found) return;
    endGapUndoForProfileSwitch();
    setSelectedProfileId(found.id);
    setProfile(cloneProfile(found));
    setStatusNotice({
      level: 'info',
      text: da
        ? `Kundeprofil "${BUILTIN_PROFILE_DA[found.id] ?? found.name}" indlæst.`
        : `Loaded profile "${found.name}".`,
    });
  };

  const handleSaveCustomProfile = () => {
    const name = saveProfileName.trim();
    if (!name) return;
    const existing = customProfiles.find((p) => p.name.toLowerCase() === name.toLowerCase());
    const saved: SplitCustomerProfile = {
      ...cloneProfile(profile),
      id: existing ? existing.id : `custom-${Date.now().toString(36)}`,
      name,
      description: profile.description || (da ? 'Gemt kundeprofil' : 'Saved customer profile'),
      builtIn: false,
    };
    const next = existing
      ? customProfiles.map((p) => (p.id === existing.id ? saved : p))
      : [...customProfiles, saved];
    setCustomProfiles(next);
    writeCustomSplitProfiles(next);
    endGapUndoForProfileSwitch();
    setSelectedProfileId(saved.id);
    setProfile(cloneProfile(saved));
    setSaveProfileName('');
    setShowSaveProfileRow(false);
    setStatusNotice({
      level: 'info',
      text: da ? `Kundeprofil "${name}" gemt.` : `Saved customer profile "${name}".`,
    });
  };

  const handleDeleteCustomProfile = () => {
    const cur = customProfiles.find((p) => p.id === selectedProfileId);
    if (!cur) return;
    const next = customProfiles.filter((p) => p.id !== cur.id);
    setCustomProfiles(next);
    writeCustomSplitProfiles(next);
    endGapUndoForProfileSwitch();
    setSelectedProfileId(BUILTIN_SPLIT_PROFILES[0].id);
    setProfile(createDefaultSplitProfile());
    setStatusNotice({
      level: 'info',
      text: da ? `Slettede profil "${cur.name}".` : `Deleted profile "${cur.name}".`,
    });
  };

  const handleExportProfileJson = () => {
    const safe = (profile.name || 'profile').replace(/[^a-zA-Z0-9._-]+/g, '_');
    onDownloadText(`desk2d_split_profile_${safe}.json`, JSON.stringify(profile, null, 2) + '\n', 'application/json');
  };

  const handleImportProfileJson = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const valid = validateSplitProfile(parsed);
      if (!valid) {
        setStatusNotice({ level: 'error', text: da ? 'Ugyldig profil-JSON.' : 'Invalid profile JSON.' });
        return;
      }
      const imported: SplitCustomerProfile = {
        ...valid,
        id: `custom-${Date.now().toString(36)}`,
        builtIn: false,
      };
      const next = [...customProfiles, imported];
      setCustomProfiles(next);
      writeCustomSplitProfiles(next);
      endGapUndoForProfileSwitch();
      setSelectedProfileId(imported.id);
      setProfile(cloneProfile(imported));
      setStatusNotice({
        level: 'info',
        text: da ? `Importerede profil "${imported.name}".` : `Imported profile "${imported.name}".`,
      });
    } catch {
      setStatusNotice({ level: 'error', text: da ? 'Kunne ikke læse profilfil.' : 'Failed to read profile file.' });
    }
  };

  // Interactive part selection + scroll card into view
  const togglePartSelection = (partId: string, additive: boolean, scrollToCard = false) => {
    const wasSelected = selectedPartIds.has(partId);
    selectionFollowsFocusRef.current = !additive;
    setSelectedPartIds((prev) => {
      const next = new Set(additive ? prev : []);
      if (next.has(partId)) next.delete(partId);
      else next.add(partId);
      return next;
    });
    // Clicking a part on the map makes it the focused part (highlight + list row) without moving the view.
    // Ctrl-click to deselect only clears the focus if it was that part.
    setFocusedPartId((cur) => (additive && wasSelected ? (cur === partId ? null : cur) : partId));
    // A framed group no longer matches the selection once a part leaves it (or the selection is replaced)
    if ((framedIdsRef.current?.length ?? 0) > 1 && !(additive && !wasSelected)) setFramedIds(null);
    if (scrollToCard) {
      setActiveTab('parts');
      setExpandedPartId(partId);
      requestAnimationFrame(() => {
        partCardRefs.current.get(partId)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
    }
  };

  /** Swatch button / Space: add or remove a part from the merge selection without moving the map or the focus. */
  const toggleMergeSelection = (partId: string) => {
    const framed = framedIdsRef.current;
    if (framed && framed.length > 1 && selectedPartIds.has(partId) && framed.includes(partId)) setFramedIds(null);
    selectionFollowsFocusRef.current = false;
    setSelectedPartIds((prev) => {
      const next = new Set(prev);
      if (next.has(partId)) next.delete(partId);
      else next.add(partId);
      return next;
    });
  };

  /**
   * List row / keyboard navigation: select the part, make it the focused part and zoom the map onto it.
   * Ctrl/Shift/Cmd-click adds or removes the row from the merge selection and frames the whole selection.
   */
  const focusPartFromList = (partId: string, additive: boolean) => {
    selectionFollowsFocusRef.current = !additive;
    let nextSel: Set<string>;
    if (additive) {
      nextSel = new Set(selectedPartIds);
      if (nextSel.has(partId)) nextSel.delete(partId);
      else nextSel.add(partId);
    } else {
      nextSel = new Set([partId]);
    }
    setSelectedPartIds(nextSel);
    if (additive && !nextSel.has(partId)) {
      setFocusedPartId(null);
      if (nextSel.size > 0) frameMapOnParts(nextSel);
      else setFramedIds(null);
      return;
    }
    setFocusedPartId(partId);
    frameMapOnParts(additive && nextSel.size > 1 ? nextSel : [partId]);
  };

  /** Arrow/Home/End keys on a focused list row move to the neighbouring row and zoom the map along. */
  const handlePartRowKeyDown = (e: React.KeyboardEvent<HTMLDivElement>, rowIdx: number, partId: string) => {
    if (e.target !== e.currentTarget) return;
    let nextIdx = -1;
    switch (e.key) {
      case 'ArrowDown':
        nextIdx = Math.min(resolvedParts.length - 1, rowIdx + 1);
        break;
      case 'ArrowUp':
        nextIdx = Math.max(0, rowIdx - 1);
        break;
      case 'Home':
        nextIdx = 0;
        break;
      case 'End':
        nextIdx = resolvedParts.length - 1;
        break;
      case 'Enter':
        e.preventDefault();
        setFocusedPartId(partId);
        frameMapOnParts([partId]);
        return;
      case ' ':
        e.preventDefault();
        setFocusedPartId(partId);
        // First Space after a plain click marks the row for merging (keeps it selected, stops it following ↑/↓);
        // after that Space toggles rows in and out of the merge selection
        if (selectionFollowsFocusRef.current && selectedPartIds.has(partId)) selectionFollowsFocusRef.current = false;
        else toggleMergeSelection(partId);
        return;
      default:
        return;
    }
    e.preventDefault();
    const next = resolvedParts[nextIdx];
    if (!next) return;
    // Arrow keys move the focused part (and the map). A plain-click selection moves along, so the highlight,
    // the chip and "Zoom to selected" agree; a merge selection built with Space/Ctrl is kept.
    if (selectionFollowsFocusRef.current) setSelectedPartIds(new Set([next.part.id]));
    setFocusedPartId(next.part.id);
    frameMapOnParts([next.part.id]);
    const node = partCardRefs.current.get(next.part.id);
    node?.focus({ preventScroll: true });
    node?.scrollIntoView({ block: 'nearest' });
  };

  // Interactive part merge / unmerge (preserving manual text assignments!)
  const handleMergeSelected = () => {
    const ids = [...selectedPartIds].filter((id) => analysis.parts.some((p) => p.id === id));
    if (ids.length < 2) return;
    const expandedIds: string[] = [];
    const existingGroups = overrides.mergedGroups ?? [];
    const consumedGroups = new Set<number>();

    for (const id of ids) {
      const p = analysis.parts.find((x) => x.id === id);
      if (p?.mergedFromIds && p.mergedFromIds.length > 0) {
        for (const origId of p.mergedFromIds) expandedIds.push(origId);
        existingGroups.forEach((g, gIdx) => {
          if (g.some((mid) => p.mergedFromIds!.includes(mid))) consumedGroups.add(gIdx);
        });
      } else {
        expandedIds.push(id);
      }
    }
    const dedup = Array.from(new Set(expandedIds));
    const newMergedId = `merged-${dedup.join('+')}`;
    const keptGroups = existingGroups.filter((_, idx) => !consumedGroups.has(idx));

    setAutoFrozenOnly(false);
    setOverrides((prev) => {
      const remapped = remapOverridesAfterMerge(prev, [...ids, ...dedup], newMergedId);
      return {
        ...remapped,
        mergedGroups: [...keptGroups, dedup],
      };
    });
    // Preserve complementary user-edited metadata across all merged members (first non-empty value per field wins)
    setPartEdits((prev) => {
      const memberEdits = ids
        .map((id) => prev[id])
        .filter((e): e is SplitPartUserEdit => Boolean(e && Object.keys(e).length > 0));
      if (memberEdits.length === 0) return prev;
      const combined: SplitPartUserEdit = {};
      for (const e of memberEdits) {
        if (combined.enabled === undefined && e.enabled !== undefined) combined.enabled = e.enabled;
        if (!combined.partName && e.partName) combined.partName = e.partName;
        if (!combined.material && e.material) combined.material = e.material;
        if (!combined.thickness && e.thickness) combined.thickness = e.thickness;
        if (combined.quantity === undefined && e.quantity !== undefined) combined.quantity = e.quantity;
        if (!combined.freeFieldValue && e.freeFieldValue) combined.freeFieldValue = e.freeFieldValue;
        if (!combined.textActionOverride && e.textActionOverride) combined.textActionOverride = e.textActionOverride;
      }
      return {
        ...prev,
        [newMergedId]: combined,
      };
    });
    setSelectedPartIds(new Set([newMergedId]));
    selectionFollowsFocusRef.current = true;
    setFocusedPartId(newMergedId);
    setFramedIds(null);
    setStatusNotice({
      level: 'info',
      text: da ? `Samlede ${ids.length} emner til 1 fil.` : `Merged ${ids.length} parts into 1 output file.`,
    });
  };

  const canUnmergeSelected = useMemo(() => {
    for (const id of selectedPartIds) {
      const p = analysis.parts.find((x) => x.id === id);
      if (p?.mergedFromIds && p.mergedFromIds.length >= 2) return true;
    }
    return false;
  }, [analysis.parts, selectedPartIds]);

  const handleUnmergeSelected = () => {
    const toRemove = new Set<string>();
    const dissolvedMergedIds = new Set<string>();
    for (const id of selectedPartIds) {
      const p = analysis.parts.find((x) => x.id === id);
      if (p?.mergedFromIds) {
        dissolvedMergedIds.add(id);
        for (const orig of p.mergedFromIds) toRemove.add(orig);
      }
    }
    if (toRemove.size === 0) return;
    setAutoFrozenOnly(false);
    setOverrides((prev) => {
      // Remove orphaned text assignments pointing to dissolved merged IDs so texts re-associate cleanly to their parts
      const nextTextAssigns: Record<string, string | null> = {};
      for (const [tid, pid] of Object.entries(prev.textAssignments ?? {})) {
        if (pid && dissolvedMergedIds.has(pid)) continue;
        nextTextAssigns[tid] = pid;
      }
      return {
        ...prev,
        mergedGroups: (prev.mergedGroups ?? []).filter((g) => !g.some((id) => toRemove.has(id))),
        textAssignments: nextTextAssigns,
      };
    });
    setSelectedPartIds(new Set());
    selectionFollowsFocusRef.current = true;
    setFocusedPartId(null);
    setFramedIds(null);
    setStatusNotice({
      level: 'info',
      text: da ? `Opdelt: ${toRemove.size} emner er separate filer igen.` : `Unmerged: ${toRemove.size} parts are separate files again.`,
    });
  };

  const handleAssignText = (textId: string, targetPartId: string | null) => {
    setConfirmClosePending(false);
    setAutoFrozenOnly(false);
    setOverrides((prev) => ({
      ...prev,
      textAssignments: {
        ...(prev.textAssignments ?? {}),
        [textId]: targetPartId,
      },
    }));
    setReassigningTextId(null);
  };

  // Apply sheet-wide unassigned note (e.g. "ALL PARTS: S355 8mm") to all parts in 1 click!
  const handleApplySheetNoteToAll = (textItem: DetectedTextItem) => {
    const parsed = parsePartMetadataFromTexts([textItem], profile, 1);
    setAutoFrozenOnly(false);
    setPartEdits((prev) => {
      const next: Record<string, SplitPartUserEdit> = { ...prev };
      for (const r of resolvedParts) {
        const cur = next[r.part.id] ?? {};
        const patch: SplitPartUserEdit = { ...cur };
        if (parsed.material) patch.material = parsed.material;
        if (parsed.thickness) patch.thickness = parsed.thickness;
        if (!parsed.material && !parsed.thickness) {
          const existingFree = cur.freeFieldValue ?? r.freeFieldValue;
          patch.freeFieldValue = existingFree ? `${existingFree}\n${textItem.cleanText}` : textItem.cleanText;
        }
        next[r.part.id] = patch;
      }
      return next;
    });
    setStatusNotice({
      level: 'info',
      text: da
        ? `Anvendte "${textItem.cleanText.slice(0, 40)}" på alle ${resolvedParts.length} emner.`
        : `Applied "${textItem.cleanText.slice(0, 40)}" across all ${resolvedParts.length} parts.`,
    });
  };

  const handleToggleLayerExcluded = (layerName: string) => {
    const up = layerName.toUpperCase();
    setProfile((prev) => {
      const exists = prev.excludedLayers.some((l) => l.toUpperCase() === up);
      return {
        ...prev,
        excludedLayers: exists
          ? prev.excludedLayers.filter((l) => l.toUpperCase() !== up)
          : [...prev.excludedLayers, layerName],
      };
    });
  };

  // Export actions
  const handleExportZip = () => {
    if (enabledParts.length === 0) return;
    try {
      const batch = buildSplitPartsExportBatch(workingDoc, analysis, profile, partEdits);
      if (!batch.zip) return;
      onDownloadBinary(batch.zip.fileName, batch.zip.bytes, batch.zip.mimeType);
      const freeName = profile.freeFieldName.trim() || 'PartInfo';
      onLog([
        `SPLITPARTS: Exported ${batch.artifacts.length} part file(s) (.${profile.exportFormat}) to "${batch.zip.fileName}" (${batch.zip.bytes.length} bytes).`,
        `Text action: ${profile.textAction}${profile.textAction !== 'delete-only' ? ` (free property: "${freeName}")` : ''}.`,
        ...batch.zip.notices.slice(0, 3).map((n) => `Split export notice: ${n}`),
      ]);
      setStatusNotice({
        level: 'info',
        text: da
          ? `Eksporterede ${batch.artifacts.length} ${batch.artifacts.length === 1 ? 'emne' : 'emner'} til "${batch.zip.fileName}".`
          : `Exported ${batch.artifacts.length} ${batch.artifacts.length === 1 ? 'part' : 'parts'} to "${batch.zip.fileName}".`,
      });
    } catch (err) {
      setStatusNotice({ level: 'error', text: err instanceof Error ? err.message : String(err) });
    }
  };

  // Invalidate any pending folder-conflict banner if analysis, profile, or edits change while it is open
  useEffect(() => {
    setPendingFolderSave(null);
  }, [analysis, partEdits, profile]);

  const fileExistsInDir = async (dirHandle: BrowserDirectoryHandle, name: string): Promise<boolean> => {
    try {
      await dirHandle.getFileHandle(name, { create: false });
      return true;
    } catch {
      return false;
    }
  };

  const resolveUniqueDiskName = async (
    dirHandle: BrowserDirectoryHandle,
    desiredName: string,
    claimedLower: Set<string>,
    conflictMode: 'overwrite' | 'rename',
  ): Promise<string> => {
    if (conflictMode === 'overwrite') {
      claimedLower.add(desiredName.toLowerCase());
      return desiredName;
    }
    let candidate = desiredName;
    if (!claimedLower.has(candidate.toLowerCase()) && !(await fileExistsInDir(dirHandle, candidate))) {
      claimedLower.add(candidate.toLowerCase());
      return candidate;
    }
    const dotIdx = desiredName.lastIndexOf('.');
    const stem = dotIdx > 0 ? desiredName.slice(0, dotIdx) : desiredName;
    const ext = dotIdx > 0 ? desiredName.slice(dotIdx) : '';
    for (let suffix = 2; suffix <= 999; suffix++) {
      candidate = `${stem}_${suffix}${ext}`;
      if (!claimedLower.has(candidate.toLowerCase()) && !(await fileExistsInDir(dirHandle, candidate))) {
        claimedLower.add(candidate.toLowerCase());
        return candidate;
      }
    }
    throw new Error(`All auto-rename slots (${stem}_2.._999${ext}) already exist in folder`);
  };

  const writeFilesToFolder = async (
    dirHandle: BrowserDirectoryHandle,
    batch: SplitBatchExportOutput,
    enabledSnapshot: ResolvedSplitPartForExport[],
    conflictMode: 'overwrite' | 'rename',
  ) => {
    setPendingFolderSave(null);
    let written = 0;
    let renamed = 0;
    const failed: string[] = [];
    const claimedLower = new Set<string>();
    const writtenArtifacts: typeof batch.artifacts = [];
    const writtenEnabled: ResolvedSplitPartForExport[] = [];
    const writtenPartNames: string[] = [];

    // 1. Write part files first, tracking ONLY successfully written parts for BOM/Manifest sidecars
    for (let i = 0; i < batch.artifacts.length; i++) {
      const art = batch.artifacts[i];
      const origName = art.serialized.fileName;
      try {
        const targetName = await resolveUniqueDiskName(dirHandle, origName, claimedLower, conflictMode);
        if (targetName !== origName) renamed++;
        const fh = await dirHandle.getFileHandle(targetName, { create: true });
        const ws = await fh.createWritable();
        await ws.write(art.serialized.bytes);
        await ws.close();
        writtenArtifacts.push(art);
        writtenEnabled.push(enabledSnapshot[i]);
        writtenPartNames.push(targetName);
        written++;
      } catch (err) {
        failed.push(`${origName}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 2. Rebuild BOM CSV & Manifest JSON ONLY from successfully written parts so sidecars NEVER point to old or missing files!
    const sidecarFiles: Array<{ fileName: string; bytes: Uint8Array }> = [];
    if (writtenArtifacts.length > 0) {
      const sidecars = buildSplitBomAndManifest(workingDoc, profile, writtenArtifacts, writtenEnabled, writtenPartNames);
      const encoder = new TextEncoder();
      if (sidecars.bomCsv) {
        sidecarFiles.push({ fileName: sidecars.bomCsv.fileName, bytes: encoder.encode(sidecars.bomCsv.content) });
      }
      if (sidecars.manifestJson) {
        sidecarFiles.push({
          fileName: sidecars.manifestJson.fileName,
          bytes: encoder.encode(sidecars.manifestJson.content),
        });
      }
    }

    for (const sc of sidecarFiles) {
      try {
        const targetName = await resolveUniqueDiskName(dirHandle, sc.fileName, claimedLower, conflictMode);
        if (targetName !== sc.fileName) renamed++;
        const fh = await dirHandle.getFileHandle(targetName, { create: true });
        const ws = await fh.createWritable();
        await ws.write(sc.bytes);
        await ws.close();
        written++;
      } catch (err) {
        failed.push(`${sc.fileName}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const expectedSidecars = (profile.includeBomCsv ? 1 : 0) + (profile.includeManifestJson ? 1 : 0);
    const totalExpected = batch.artifacts.length + (writtenArtifacts.length > 0 ? expectedSidecars : 0);
    onLog([
      `SPLITPARTS: Saved ${written}/${totalExpected} file(s) to folder "${dirHandle.name || 'selected folder'}"${renamed > 0 ? ` (${renamed} auto-renamed to preserve existing files)` : ''}.`,
      ...failed.slice(0, 3).map((e) => `Folder save error: ${e}`),
    ]);
    setStatusNotice({
      level: failed.length > 0 ? 'warn' : 'info',
      text:
        failed.length > 0
          ? da
            ? `Gemte ${written}/${totalExpected} filer (${failed.length} fejlede).`
            : `Saved ${written}/${totalExpected} files (${failed.length} failed).`
          : da
            ? `Gemte ${written} filer direkte i mappen "${dirHandle.name || ''}"${renamed > 0 ? ` (${renamed} omdøbt for at bevare eksisterende filer)` : ''}.`
            : `Saved ${written} files directly to folder "${dirHandle.name || ''}"${renamed > 0 ? ` (${renamed} auto-renamed to preserve existing files)` : ''}.`,
    });
  };

  const handleSaveToFolder = async () => {
    if (enabledParts.length === 0) return;
    const picker = (
      window as unknown as {
        showDirectoryPicker?: (opts?: { mode?: 'read' | 'readwrite' }) => Promise<BrowserDirectoryHandle>;
      }
    ).showDirectoryPicker;
    if (typeof picker !== 'function') {
      handleExportZip();
      return;
    }
    try {
      const dirHandle = await picker({ mode: 'readwrite' });
      const batch = buildSplitPartsExportBatch(workingDoc, analysis, profile, partEdits, { skipZip: true });
      const enabledSnapshot = [...enabledParts];
      const plannedNames = [
        ...batch.artifacts.map((a) => a.serialized.fileName),
        ...(batch.bomCsv ? [batch.bomCsv.fileName] : []),
        ...(batch.manifestJson ? [batch.manifestJson.fileName] : []),
      ];

      // Pre-check for existing files in the destination folder so source or prior drawings are NEVER silently overwritten!
      const existingNames: string[] = [];
      for (const name of plannedNames) {
        if (await fileExistsInDir(dirHandle, name)) {
          existingNames.push(name);
        }
      }
      if (existingNames.length > 0) {
        setPendingFolderSave({ dirHandle, batch, enabledSnapshot, existingNames });
        return;
      }

      await writeFilesToFolder(dirHandle, batch, enabledSnapshot, 'overwrite');
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      setStatusNotice({ level: 'error', text: err instanceof Error ? err.message : String(err) });
    }
  };

  const handleOpenInTabs = () => {
    if (enabledParts.length === 0) return;
    const maxTabs = 20;
    const slice = enabledParts.slice(0, maxTabs);
    const docs = slice.map((item) => ({
      doc: buildSplitPartDocument(workingDoc, item, profile),
      fileName: item.fileName,
    }));
    onOpenDocsAsTabs(docs, { fromActiveDrawing: !activeExtDoc });
    onLog([
      `SPLITPARTS: Opened ${docs.length} split part(s) as Desk2D tabs${enabledParts.length > maxTabs ? ` (capped at ${maxTabs}; use Export ZIP for all ${enabledParts.length})` : ''}.`,
    ]);
    onClose();
  };

  // Lightweight O(N) preview of active drawing cleanup targets before applying
  const cleanupPreview = useMemo(() => {
    if (activeExtDoc || enabledParts.length === 0) {
      return {
        affectedTextCount: 0,
        skippedLockedCount: 0,
        blockedByPropertyLimit: false,
        propertyLimitReason: undefined as 'count' | 'length' | undefined,
      };
    }
    return countSplitCleanupTargets(workingDoc, resolvedParts, Boolean(analysis.scopedSelection));
  }, [activeExtDoc, analysis.scopedSelection, enabledParts.length, resolvedParts, workingDoc]);

  const cleanupTexts = useMemo(() => confirmCleanPending && !activeExtDoc
    ? previewSplitCleanupTexts(workingDoc, resolvedParts, Boolean(analysis.scopedSelection))
    : [], [activeExtDoc, analysis.scopedSelection, confirmCleanPending, resolvedParts, workingDoc]);
  const cleanupTargetLayer = profile.targetTextLayer.trim() || 'ETCH';

  const handleConfirmCleanActiveDoc = () => {
    if (activeExtDoc) return;
    const res = applySplitTextCleanupToDocument(workingDoc, analysis, profile, partEdits);
    setConfirmCleanPending(false);
    if (res.blockedByPropertyLimit) {
      setStatusNotice({
        level: 'error',
        text:
          res.propertyLimitReason === 'length'
            ? da
              ? 'Rensning blokeret: En eller flere brugerdefinerede egenskaber overskrider længdegrænsen (256 tegn pr. nøgle / 16 KB pr. værdi) — forkort nøglen, teksten eller skabelonen først.'
              : 'Cleanup blocked: One or more custom properties exceed the length limit (256-char key / 16 KB value) — shorten the key, text, or template first.'
            : da
              ? 'Rensning blokeret: Tegningen vil overskride grænsen på 256 brugerdefinerede egenskaber — slet overflødige egenskaber først for at undgå datatab.'
              : 'Cleanup blocked: Drawing would exceed the 256 custom property limit — remove unused properties first so no text metadata is lost.',
      });
      return;
    }
    if (res.affectedTextCount === 0) {
      setStatusNotice({
        level: 'warn',
        text:
          res.skippedLockedCount > 0
            ? da
              ? `Ingen tekster ændret (${res.skippedLockedCount} ligger på låste lag).`
              : `No texts modified (${res.skippedLockedCount} are on locked layers).`
            : da
              ? 'Ingen matchede tekster at slette eller flytte med den valgte teksthandling.'
              : 'No matched text entities to delete or move under the current text action.',
      });
      return;
    }

    // Freeze current resolved metadata (including raw/remainder) AND frame classifications BEFORE source texts are removed,
    // so exporting a ZIP immediately after cleaning NEVER loses parsed metadata or flips border-frame classification!
    const frozenEdits: Record<string, SplitPartUserEdit> = { ...partEdits };
    for (const r of resolvedParts) {
      frozenEdits[r.part.id] = {
        ...(frozenEdits[r.part.id] ?? {}),
        enabled: r.enabled,
        partName: r.partName,
        material: r.material,
        thickness: r.thickness,
        quantity: r.quantity,
        rawCombinedOverride: frozenEdits[r.part.id]?.rawCombinedOverride ?? r.part.parsed.rawCombined,
        remainderOverride: frozenEdits[r.part.id]?.remainderOverride ?? r.part.parsed.remainder,
      };
    }
    const frozenFrameOverrides: Record<string, boolean> = { ...(overrides.frameIgnoreOverrides ?? {}) };
    for (const fr of analysis.frames) {
      frozenFrameOverrides[fr.id] = fr.ignored;
    }

    const wasCleanBeforeFreeze = !hasUnsavedOverrides;

    onApplyCleanupToActiveDoc(
      () => res.doc,
      `SPLITPARTS: Cleaned ${res.affectedTextCount} matched text object(s) (${profile.textAction})${res.skippedLockedCount > 0 ? `, skipped ${res.skippedLockedCount} on locked layers` : ''}.`,
      (applied) => {
        if (applied) {
          if (wasCleanBeforeFreeze) setAutoFrozenOnly(true);
          setPartEdits(frozenEdits);
          // The cleaned texts now live only in the frozen part edits: an Undo of an earlier Close gaps would put older
          // edits back and lose them, so it ends here (the closing lines stay; Ctrl+Z in the drawing still undoes them)
          setGapUndo((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => !key.startsWith('active-'))));
          forgetGapUndoEnded((key) => !key.startsWith('active-'));
          if (analysis.frames.length > 0) {
            setOverrides((prev) => ({
              ...prev,
              frameIgnoreOverrides: {
                ...frozenFrameOverrides,
                ...(prev.frameIgnoreOverrides ?? {}),
              },
            }));
          }
          setStatusNotice({
            level: res.skippedLockedCount > 0 ? 'warn' : 'info',
            text: da
              ? `Rensede ${res.affectedTextCount} tekstobjekter i den aktive tegning${res.skippedLockedCount > 0 ? ` (${res.skippedLockedCount} sprunget over på låste lag)` : ''} — metadata bevaret (Ctrl+Z fortryder).`
              : `Cleaned ${res.affectedTextCount} text object(s) in active drawing${res.skippedLockedCount > 0 ? ` (${res.skippedLockedCount} skipped on locked layers)` : ''} — metadata preserved (Ctrl+Z to undo).`,
          });
        } else {
          setStatusNotice({
            level: 'error',
            text: da
              ? 'Rensning afbrudt: Skift til Model Space uden aktiv Trace først.'
              : 'Cleanup blocked: Switch to Model Space with no active Trace overlay first.',
          });
        }
      },
    );
  };

  const partIndexById = useMemo(() => {
    const m = new Map<string, number>();
    analysis.parts.forEach((p, idx) => m.set(p.id, idx));
    return m;
  }, [analysis.parts]);

  // The focused part (stale ids after merge/unmerge/source switch simply resolve to "none")
  const focusedRowIdx = focusedPartId ? resolvedParts.findIndex((r) => r.part.id === focusedPartId) : -1;
  const focusedResolved = focusedRowIdx >= 0 ? resolvedParts[focusedRowIdx] : null;
  const focusedColor = focusedRowIdx >= 0 ? partPalette[focusedRowIdx % partPalette.length] : partPalette[0];
  const focusedPart = focusedResolved?.part ?? null;
  const framedGroupCount = framedIds ? framedIds.filter((id) => partById.has(id)).length : 0;
  const isZoomedIn = mapView !== null;
  // Manual view with nothing in focus: say what changed (zoomed in/out, or only panned at overview scale)
  const zoomLabel = mapView === null || Math.abs(mapView.upp - fitAllView.upp) <= fitAllView.upp * 1e-6
    ? (da ? 'Panoreret' : 'Panned')
    : mapView.upp > fitAllView.upp
      ? (da ? 'Zoomet ud' : 'Zoomed out')
      : (da ? 'Zoomet ind' : 'Zoomed in');
  const isFocusedFramed = Boolean(focusedPart && framedGroupCount === 1 && framedIds?.[0] === focusedPart.id);
  let selectedCount = 0;
  for (const id of selectedPartIds) if (partById.has(id)) selectedCount++;
  // 2+ parts selected but not framed together (e.g. Ctrl-clicks on the map): name the selection, not one part —
  // unless the map is framing the current part, then "Viewing <part>" is what the map shows
  const showSelectionGroup = framedGroupCount <= 1 && selectedCount > 1 && !isFocusedFramed;
  // The focused part is not necessarily selected (arrow keys after Space-marking): call it "Current" then
  const focusedWord = isFocusedFramed
    ? (da ? 'Viser' : 'Viewing')
    : focusedPart && selectedPartIds.has(focusedPart.id)
      ? (da ? 'Valgt' : 'Selected')
      : (da ? 'Aktuel' : 'Current');
  /**
   * Zoom to selected: frame the selected parts. The current part (close-up, chip) must be one of them, so it moves to
   * the selected part — or to the first selected part in list order when the current one is not selected.
   */
  const frameSelection = () => {
    const ids = [...selectedPartIds].filter((id) => partById.has(id));
    if (ids.length === 0) return;
    if (!focusedPartId || !selectedPartIds.has(focusedPartId)) {
      const first = resolvedParts.find((r) => selectedPartIds.has(r.part.id));
      setFocusedPartId(first ? first.part.id : ids[0]);
    }
    frameMapOnParts(ids);
  };
  const mapStatusText = framedGroupCount > 1
    ? `${da ? 'Viser' : 'Viewing'} ${framedGroupCount} ${da ? 'valgte emner' : 'selected parts'}`
    : showSelectionGroup
      ? `${selectedCount} ${da ? 'valgte emner' : 'selected parts'}`
      : focusedResolved
        ? `${focusedWord} ${focusedResolved.partName}`
        : isZoomedIn
          ? zoomLabel
          : (da ? 'Viser alle emner' : 'Showing all parts');

  // Close-up of the focused part: its lines exactly as drawn (display only; hole count comes from the part detection)
  const closeUp = useMemo(() => {
    if (!focusedPart || !showCloseUp) return null;
    const b = focusedPart.bbox;
    const w = Math.max(1e-6, b.maxX - b.minX);
    const h = Math.max(1e-6, b.maxY - b.minY);
    const pad = Math.max(w, h) * 0.08;
    return {
      viewBox: `${b.minX - pad} ${-b.maxY - pad} ${w + pad * 2} ${h + pad * 2}`,
      lines: (partPointAttrs.get(focusedPart.id) ?? []).filter((pts) => pts.length > 0),
      gapRing: Math.max(w, h) * 0.035,
    };
  }, [focusedPart, partPointAttrs, showCloseUp]);
  // Everything the parts list can show or act on — deliberately excluding map view / layout state
  // (mapView, mapSize, isPanning, mapShare, bodyWidth, isResizing, framedIds), which change every frame.
  // The list handlers reach the map through refs (mapGeomRef, framedIdsRef), so they never go stale.
  const partsTabGateDeps = [
    doc, selectedIds, uiLang, onDownloadBinary, onDownloadText, onOpenDocsAsTabs, onApplyCleanupToActiveDoc, onLog, onClose,
    externalDocs, activeSourceId, statusNotice, isDragOver, customProfiles, profile, selectedProfileId, saveProfileName,
    showSaveProfileRow, activeTab, overrides, partEdits, autoFrozenOnly, selectedPartIds, expandedPartId, reassigningTextId,
    showUnassignedDrawer, confirmClosePending, confirmCleanPending, pendingFolderSave, showTextLinks, focusedPartId, showCloseUp,
    analysis, resolvedParts, enabledParts, unassignedTexts, hasUnsavedOverrides, canUnmergeSelected, gapUndo,
  ];
  // Map layer: same as the list plus what the drawn markers depend on (badge/pill size follows the zoom level)
  const mapLayerGateDeps = [...partsTabGateDeps, mapGeometry.fontUnit, partPointAttrs, partIndexById];

  // Live preview of freeFieldTemplate on Part #1 for Tab 3 (honors frozen raw/remainder after cleanup)
  const freeFieldPreview = useMemo(() => {
    const sample = resolvedParts[0];
    if (!sample) return '';
    const sampleEdit = partEdits[sample.part.id];
    return renderSplitTemplate(profile.freeFieldTemplate || '{raw}', {
      part: sample.partName,
      index: sample.part.index,
      material: sample.material,
      thickness: sample.thickness,
      qty: sample.quantity,
      raw: sampleEdit?.rawCombinedOverride ?? sample.part.parsed.rawCombined,
      remainder: sampleEdit?.remainderOverride ?? sample.part.parsed.remainder,
      source: workingDoc.name,
      width: sample.part.width,
      height: sample.part.height,
    });
  }, [partEdits, profile.freeFieldTemplate, resolvedParts, workingDoc.name]);

  // Live parser sample preview for Tab 2 (first part that has matched text)
  const sampleParsedPart = useMemo(
    () => analysis.parts.find((p) => p.parsed.rawCombined.length > 0) ?? analysis.parts[0] ?? null,
    [analysis.parts],
  );

  const isCustomProfileSelected = customProfiles.some((p) => p.id === selectedProfileId);

  const dwgFooterAlert: 'none' | 'loss-risk' | 'props-omitted' = useMemo(() => {
    if (profile.exportFormat !== 'dwg' || profile.includeBomCsv || profile.includeManifestJson) return 'none';
    const hasMoveToProp =
      enabledParts.some((r) => r.textAction === 'move-to-property') ||
      (enabledParts.length === 0 && profile.textAction === 'move-to-property');
    if (hasMoveToProp) return 'loss-risk';
    const hasOtherCustomProps =
      enabledParts.some((r) => r.textAction !== 'delete-only' && Object.keys(r.customProperties).length > 0) ||
      (enabledParts.length === 0 && profile.textAction !== 'delete-only');
    return hasOtherCustomProps ? 'props-omitted' : 'none';
  }, [enabledParts, profile.exportFormat, profile.includeBomCsv, profile.includeManifestJson, profile.textAction]);

  return (
    <div
      className="modal-backdrop"
      data-testid="split-parts-dialog"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) requestClose();
      }}
    >
      <div
        ref={cardRef}
        tabIndex={-1}
        className={`modal-card modal-split-parts${isDragOver ? ' is-drag-over' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="split-parts-dialog-title"
        onDragEnter={(e) => {
          if (!hasFileDragPayload(e.dataTransfer)) return;
          e.preventDefault();
          e.stopPropagation();
          dragDepthRef.current += 1;
          setIsDragOver(true);
        }}
        onDragOver={(e) => {
          if (!hasFileDragPayload(e.dataTransfer)) return;
          e.preventDefault();
          e.stopPropagation();
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setIsDragOver(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          dragDepthRef.current = 0;
          setIsDragOver(false);
          const dropped = extractDroppedFiles(e.dataTransfer);
          if (dropped.files.length > 0) void loadExternalFiles(dropped.files);
        }}
      >
        {/* Hidden file inputs */}
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={NESTING_FILE_ACCEPT}
          style={{ display: 'none' }}
          onChange={(e) => {
            const list = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = '';
            if (list.length > 0) void loadExternalFiles(list);
          }}
        />
        <input
          ref={profileImportRef}
          type="file"
          accept=".json,application/json"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void handleImportProfileJson(f);
          }}
        />

        {/* Header */}
        <div className="modal-header split-header">
          <div className="split-header-left">
            <h3 id="split-parts-dialog-title">
              {da ? 'Opdel emner' : 'Split Parts'}
            </h3>
            <div className="split-header-pills">
              <span className="split-pill accent" data-testid="split-part-count-pill">
                {analysis.parts.length} {da ? (analysis.parts.length === 1 ? 'emne' : 'emner') : (analysis.parts.length === 1 ? 'part' : 'parts')}
              </span>
              <span className="split-pill">
                {analysis.texts.length - unassignedTexts.length}/{analysis.texts.length} {da ? 'tekster matchet' : 'texts matched'}
              </span>
              {analysis.frames.length > 0 && (
                <span className="split-pill warn">
                  {analysis.frames.length} {da ? (analysis.frames.length === 1 ? 'arkkontur' : 'arkkonturer') : (analysis.frames.length === 1 ? 'sheet outline' : 'sheet outlines')}
                </span>
              )}
            </div>
          </div>

          <div className="split-header-actions">
            <label className="split-profile-picker" title={da ? 'Vælg kundeprofil' : 'Select customer profile'}>
              <span>
                {da ? 'Profil:' : 'Profile:'}
              </span>
              <select
                data-testid="split-profile-select"
                value={selectedProfileId}
                onChange={(e) => handleSelectProfile(e.target.value)}
              >
                <optgroup label={da ? 'Indbyggede profiler' : 'Built-in Profiles'}>
                  {BUILTIN_SPLIT_PROFILES.map((p) => (
                    <option key={p.id} value={p.id}>
                      {da ? BUILTIN_PROFILE_DA[p.id] ?? p.name : p.name}
                    </option>
                  ))}
                </optgroup>
                {customProfiles.length > 0 && (
                  <optgroup label={da ? 'Gemte kundeprofiler' : 'Saved Customer Profiles'}>
                    {customProfiles.map((p) => (
                      <option key={p.id} value={p.id}>{p.name}</option>
                    ))}
                  </optgroup>
                )}
              </select>
            </label>
            {isProfileModified && (
              <span className="split-profile-modified" role="status">
                {da ? 'Ugemte profilændringer' : 'Unsaved profile changes'}
              </span>
            )}
            <button
              type="button"
              className="mini-btn"
              onClick={() => fileInputRef.current?.click()}
              title={da ? `Indlæs kunde-CAD-fil (${NESTING_SUPPORTED_EXT_LABEL})` : `Load customer CAD file (${NESTING_SUPPORTED_EXT_LABEL})`}
            >
              + {da ? 'Indlæs fil…' : 'Load File…'}
            </button>
            <ContextFeedbackButton
              toolId="splitParts"
              toolLabel={da ? 'Opdel emner' : 'Split Parts'}
              da={da}
              workingFileName={activeExtDoc?.fileName ?? null}
            />
            <button type="button" className="dock-close" onClick={requestClose} aria-label={da ? 'Luk' : 'Close'}>
              ✕
            </button>
          </div>
        </div>

        {/* Unsaved Close Confirmation Banner */}
        {confirmClosePending && (
          <div className="split-confirm-bar" role="alert">
            <span>
              {da
                ? 'Du har ugemte ændringer til profil eller emner. Vil du kassere dem og lukke?'
                : 'You have unsaved changes to this profile or these parts. Discard changes and close?'}
            </span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="mini-btn" onClick={() => setConfirmClosePending(false)}>
                {da ? 'Bliv her' : 'Keep Editing'}
              </button>
              <button type="button" className="btn-danger" onClick={() => onClose()}>
                {da ? 'Kassér & luk' : 'Discard & Close'}
              </button>
            </div>
          </div>
        )}

        {/* Active Drawing Cleanup Confirmation Banner */}
        {confirmCleanPending && (
          <div className="split-confirm-bar" role="alert" data-testid="split-clean-preview">
            <span>{da ? 'Disse tekster ændres i tegningen. Ctrl+Z fortryder.' : 'These texts will change in the drawing. Ctrl+Z undoes the cleanup.'}</span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button type="button" className="mini-btn" onClick={() => setConfirmCleanPending(false)}>
                {da ? 'Annuller' : 'Cancel'}
              </button>
              <button
                type="button"
                className="btn-primary"
                data-testid="split-confirm-clean-btn"
                disabled={cleanupTexts.length === 0}
                onClick={handleConfirmCleanActiveDoc}
              >
                {da ? 'Bekræft rensning' : 'Confirm Cleanup'}
              </button>
            </div>
            <ul className="split-clean-targets" tabIndex={0} aria-label={da ? 'Tekster til rensning' : 'Texts to clean'}>
              {cleanupTexts.map(({ id, text, layer, action }) => (
                <li key={id}>
                  <strong>{action === 'delete' ? (da ? 'Slet' : 'Delete') : (da ? `Flyt til ${cleanupTargetLayer}` : `Move to ${cleanupTargetLayer}`)}</strong>
                  {' · '}{layer}{' · '}{text}
                </li>
              ))}
            </ul>
            {cleanupPreview.skippedLockedCount > 0 && (
              <span>{da ? `Tekster bevaret på låste lag: ${cleanupPreview.skippedLockedCount}` : `Texts kept on locked layers: ${cleanupPreview.skippedLockedCount}`}</span>
            )}
          </div>
        )}

        {/* Folder Save Overwrite Protection Banner */}
        {pendingFolderSave && (
          <div className="split-confirm-bar" role="alert" data-testid="split-folder-conflict-bar">
            <span>
              {da
                ? `${pendingFolderSave.existingNames.length} fil(er) findes allerede i "${pendingFolderSave.dirHandle.name || 'mappen'}" (${pendingFolderSave.existingNames.slice(0, 3).join(', ')}${pendingFolderSave.existingNames.length > 3 ? ', …' : ''}). Vil du omdøbe nye filer automatisk eller overskrive?`
                : `${pendingFolderSave.existingNames.length} file(s) already exist in "${pendingFolderSave.dirHandle.name || 'selected folder'}" (${pendingFolderSave.existingNames.slice(0, 3).join(', ')}${pendingFolderSave.existingNames.length > 3 ? ', …' : ''}). Auto-rename new files or overwrite existing?`}
            </span>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button type="button" className="mini-btn" onClick={() => setPendingFolderSave(null)}>
                {da ? 'Annuller' : 'Cancel'}
              </button>
              <button
                type="button"
                className="btn-danger"
                onClick={() =>
                  void writeFilesToFolder(
                    pendingFolderSave.dirHandle,
                    pendingFolderSave.batch,
                    pendingFolderSave.enabledSnapshot,
                    'overwrite',
                  )
                }
              >
                {da ? 'Overskriv eksisterende' : 'Overwrite Existing'}
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() =>
                  void writeFilesToFolder(
                    pendingFolderSave.dirHandle,
                    pendingFolderSave.batch,
                    pendingFolderSave.enabledSnapshot,
                    'rename',
                  )
                }
              >
                {da ? 'Behold eksisterende (omdøb _2)' : 'Keep Existing (Auto-rename _2)'}
              </button>
            </div>
          </div>
        )}

        {/* Source Selector & Notice Strip */}
        {(externalDocs.length > 0 || selectedIds.size > 0 || statusNotice || openOutlineParts.length > 0 || gapUndoPlan || analysis.regexWarnings.length > 0 || analysis.skippedLooseGeoCount > 0 || cleanupPreview.blockedByPropertyLimit) && (
          <div className="split-subbar">
            <div className="split-source-chips">
              <button
                type="button"
                className={`mini-btn split-active-source${activeSourceId === 'active-all' ? ' accent' : ''}`}
                title={doc.name}
                onClick={() => switchSource('active-all')}
              >
                {da ? 'Aktiv tegning' : 'Active Drawing'}
              </button>
              {selectedIds.size > 0 && (
                <button
                  type="button"
                  className={`mini-btn${activeSourceId === 'active-selection' ? ' accent' : ''}`}
                  onClick={() => switchSource('active-selection')}
                >
                  {da ? `Markering (${selectedIds.size})` : `Selection (${selectedIds.size})`}
                </button>
              )}
              {externalDocs.map((ext) => (
                <span key={ext.id} className="split-ext-chip">
                  <button
                    type="button"
                    className={`mini-btn${activeSourceId === ext.id ? ' accent' : ''}`}
                    onClick={() => switchSource(ext.id)}
                  >
                    {ext.fileName}
                  </button>
                  <button
                    type="button"
                    className="split-chip-x"
                    aria-label={`${da ? 'Fjern' : 'Remove'} ${ext.fileName}`}
                    onClick={() => {
                      setExternalDocs((prev) => prev.filter((x) => x.id !== ext.id));
                      if (activeSourceId === ext.id) switchSource('active-all');
                    }}
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
            {analysis.skippedLooseGeoCount > 0 && (
              <div className="split-notice warn">
                <span>
                  {da
                    ? `${analysis.skippedLooseGeoCount} løse objekter uden for blokke udeladt.`
                    : `${analysis.skippedLooseGeoCount} loose non-block entities omitted.`}
                </span>
                <button
                  type="button"
                  className="mini-btn"
                  onClick={() => updateProfile({ detectionMode: 'contours-and-proximity', resolveBlocks: true })}
                >
                  {da ? 'Skift til Auto' : 'Switch to Auto'}
                </button>
              </div>
            )}
            {openOutlineParts.length > 0 && (
              <div className="split-notice warn split-gap-summary" role="status" data-testid="split-open-outline-summary">
                <span>
                  ⚠{' '}
                  {da
                    ? `${openOutlineParts.length} ${openOutlineParts.length === 1 ? 'emne har en åben kontur' : 'emner har åbne konturer'} (${openOutlineGapCount} mellemrum på højst ${OUTLINE_GAP_MAX_MM} mm)${openOutlineHoleCount > 0 ? ` — ${openOutlineHoleCount} ${openOutlineHoleCount === 1 ? 'hul' : 'huller'} indeni eksporteres som ${openOutlineHoleCount === 1 ? 'separat emne' : 'separate emner'}` : ''}.`
                    : `${openOutlineParts.length} ${openOutlineParts.length === 1 ? 'part has an open outline' : 'parts have open outlines'} (${openOutlineGapCount} ${openOutlineGapCount === 1 ? 'gap' : 'gaps'} of at most ${OUTLINE_GAP_MAX_MM} mm)${openOutlineHoleCount > 0 ? ` — ${openOutlineHoleCount} ${openOutlineHoleCount === 1 ? 'hole' : 'holes'} inside ${openOutlineHoleCount === 1 ? 'is' : 'are'} exported as ${openOutlineHoleCount === 1 ? 'a separate part' : 'separate parts'}` : ''}.`}
                </span>
                <button
                  type="button"
                  className="mini-btn"
                  data-testid="split-open-outline-show-btn"
                  onClick={showOpenOutlines}
                  title={da ? 'Zoom kortet ind på mellemrummene' : 'Zoom the map onto the gaps'}
                >
                  {da ? 'Vis' : 'Show'}
                </button>
                <button
                  type="button"
                  ref={closeAllGapsBtnRef}
                  className="mini-btn"
                  data-testid="split-close-all-gaps-btn"
                  onClick={() => closeOutlineGapsOf(openOutlineParts)}
                  title={da
                    ? 'Tegn en ret linje over hvert vist mellemrum (på konturens lag), så hullerne hører til pladen. Kan fortrydes.'
                    : 'Draw a straight line across each gap shown (on the outline\'s layer) so the holes belong to the plate. Undoable.'}
                >
                  {da ? 'Luk alle mellemrum' : 'Close all gaps'}
                </button>
              </div>
            )}
            {gapUndoPlan && (
              <div className="split-notice info split-gap-summary" role="status" data-testid="split-gaps-closed-notice">
                <span>
                  {gapUndoText}
                  {gapUndoEnded[activeSourceId] && (
                    <strong id="split-gaps-undo-unavailable" data-testid="split-gaps-undo-unavailable">
                      {' '}
                      {activeExtDoc
                        ? (da
                          ? `Fortryd er ikke tilgængelig efter et profilskift — de lukkende linjer bliver i ${activeExtDoc.fileName}.`
                          : `Undo is not available after a profile change — the closing lines stay in ${activeExtDoc.fileName}.`)
                        : (da
                          ? 'Fortryd er ikke tilgængelig efter et profilskift — brug Ctrl+Z i tegningen, når Opdel emner er lukket.'
                          : 'Undo is not available after a profile change — use Ctrl+Z in the drawing once Split Parts is closed.')}
                    </strong>
                  )}
                  {!gapUndoEnded[activeSourceId] && gapUndoPlan.revertsLaterChanges && (
                    <strong data-testid="split-gaps-undo-reverts">
                      {' '}
                      {da
                        ? 'Fortryd sætter også de sammenlægninger, teksttilknytninger, navne og indstillinger tilbage, som er ændret siden.'
                        : 'Undo also reverts the merges, text links, names and settings changed since then.'}
                    </strong>
                  )}
                </span>
                <button
                  type="button"
                  ref={gapUndoBtnRef}
                  className="mini-btn"
                  data-testid="split-gaps-undo-btn"
                  onClick={undoGapClose}
                  disabled={Boolean(gapUndoEnded[activeSourceId])}
                  aria-describedby={gapUndoEnded[activeSourceId] ? 'split-gaps-undo-unavailable' : undefined}
                >
                  {da ? 'Fortryd' : 'Undo'}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setGapUndo((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => key !== activeSourceId)));
                    forgetGapUndoEnded((key) => key !== activeSourceId);
                  }}
                  aria-label={da ? 'Luk besked' : 'Dismiss'}
                >
                  ×
                </button>
              </div>
            )}
            {statusNotice && (
              <div className={`split-notice ${statusNotice.level}`} role="status">
                <span>{statusNotice.text}</span>
                <button type="button" onClick={() => setStatusNotice(null)} aria-label={da ? 'Luk besked' : 'Dismiss'}>×</button>
              </div>
            )}
            {cleanupPreview.blockedByPropertyLimit && (
              <div className="split-notice warn" role="alert">
                {cleanupPreview.propertyLimitReason === 'length'
                  ? da
                    ? 'Rens aktiv tegning er blokeret: En eller flere brugerdefinerede egenskaber overskrider længdegrænsen (256 tegn pr. nøgle / 16 KB pr. værdi).'
                    : 'Clean Active Drawing blocked: One or more custom properties exceed the length limit (256-char key / 16 KB value).'
                  : da
                    ? 'Rens aktiv tegning er blokeret: Tegningen vil overskride grænsen på 256 brugerdefinerede egenskaber.'
                    : 'Clean Active Drawing blocked: Drawing would exceed the 256 custom property limit.'}
              </div>
            )}
            {analysis.regexWarnings.length > 0 && (
              <div className="split-notice warn" role="alert">
                {analysis.regexWarnings.join(' · ')}
              </div>
            )}
          </div>
        )}

        {/* Main 2-Column Body */}
        <div
          ref={bodyRef}
          className={`modal-body split-body${isResizing ? ' is-resizing' : ''}`}
          style={{ ['--split-map-share' as string]: `${(effectiveMapShare * 100).toFixed(2)}%` } as React.CSSProperties}
        >
          {/* LEFT PANE: Interactive Visual Drawing Map */}
          <div className="split-map-pane">
            <div className="split-map-toolbar">
              <div className="split-map-tools-left">
                <button
                  type="button"
                  className="mini-btn"
                  data-testid="split-zoom-in-btn"
                  disabled={analysis.parts.length === 0}
                  onClick={() => zoomMapAt(1.4, mapSize.w / 2, mapSize.h / 2)}
                  title={da ? 'Zoom ind' : 'Zoom In'}
                  aria-label={da ? 'Zoom ind' : 'Zoom In'}
                >
                  +
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  data-testid="split-zoom-out-btn"
                  disabled={analysis.parts.length === 0}
                  onClick={() => zoomMapAt(1 / 1.4, mapSize.w / 2, mapSize.h / 2)}
                  title={da ? 'Zoom ud' : 'Zoom Out'}
                  aria-label={da ? 'Zoom ud' : 'Zoom Out'}
                >
                  −
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  data-testid="split-fit-all-btn"
                  onClick={() => {
                    pendingViewRef.current = null;
                    setFramedIds(null);
                    setMapView(null);
                  }}
                  title={da ? 'Vis alle emner' : 'Fit all parts'}
                >
                  {da ? 'Vis alle' : 'Fit all'}
                </button>
                <button
                  type="button"
                  className="mini-btn"
                  data-testid="split-zoom-selected-btn"
                  disabled={selectedCount === 0 && !focusedResolved}
                  onClick={() => {
                    if (selectedCount > 0) frameSelection();
                    else if (focusedResolved) frameMapOnParts([focusedResolved.part.id]);
                  }}
                  title={da ? 'Zoom til de valgte emner' : 'Zoom to the selected parts'}
                >
                  {da ? 'Zoom til valgte' : 'Zoom to selected'}
                </button>
                <label className="split-inline-check">
                  <input
                    type="checkbox"
                    checked={showTextLinks}
                    onChange={(e) => setShowTextLinks(e.target.checked)}
                  />
                  <span>{da ? 'Tekst-koblinger' : 'Text links'}</span>
                </label>
                <label className="split-inline-check">
                  <input
                    type="checkbox"
                    data-testid="split-closeup-toggle"
                    checked={showCloseUp}
                    onChange={(e) => setShowCloseUp(e.target.checked)}
                  />
                  <span>{da ? 'Nærbillede' : 'Close-up'}</span>
                </label>
              </div>
              <div className="split-map-tools-right">
                <button
                  type="button"
                  className="mini-btn"
                  data-testid="split-merge-btn"
                  disabled={selectedCount < 2}
                  onClick={handleMergeSelected}
                  title={da ? 'Vælg 2+ emner (Ctrl/Shift-klik eller "Vælg"-knap) for at samle dem i én fil' : 'Select 2+ parts (Ctrl/Shift-click or Select button) to merge them into 1 file'}
                >
                  {da ? `Saml (${selectedCount})` : `Merge (${selectedCount})`}
                </button>
                {canUnmergeSelected && (
                  <button type="button" className="mini-btn" onClick={handleUnmergeSelected}>
                    {da ? 'Opdel gruppe' : 'Unmerge'}
                  </button>
                )}
              </div>
            </div>

            {reassigningTextId && (
              <div className="split-reassign-banner" data-testid="split-reassign-banner">
                <span>
                  {da
                    ? `Klik på et emne på kortet for at tilknytte teksten "${textById.get(reassigningTextId)?.cleanText.slice(0, 42) ?? ''}"`
                    : `Click any part on the map to assign text "${textById.get(reassigningTextId)?.cleanText.slice(0, 42) ?? ''}"`}
                </span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className="mini-btn"
                    onClick={() => handleAssignText(reassigningTextId, null)}
                  >
                    {da ? 'Fjern kobling' : 'Unassign'}
                  </button>
                  <button type="button" className="mini-btn" onClick={() => setReassigningTextId(null)}>
                    {da ? 'Annuller' : 'Cancel'}
                  </button>
                </div>
              </div>
            )}

            <div
              ref={mapCanvasRef}
              className={`split-map-canvas${isPanning ? ' is-panning' : ''}`}
              data-testid="split-map-canvas"
              onMouseDown={(e) => {
                // Suppress the browser's middle-click autoscroll so middle-drag pans the map
                if (e.button === 1) e.preventDefault();
              }}
              onAuxClick={(e) => e.preventDefault()}
              onPointerDown={(e) => {
                if (analysis.parts.length === 0) return;
                const target = e.target as Element;
                const onBackground =
                  target === e.currentTarget ||
                  target.tagName.toLowerCase() === 'svg' ||
                  Boolean(target.closest?.('.split-svg-frame'));
                if (e.button === 1 || (e.button === 0 && (e.altKey || onBackground))) {
                  e.preventDefault();
                  e.currentTarget.setPointerCapture?.(e.pointerId);
                  panDragRef.current = {
                    pointerId: e.pointerId,
                    startX: e.clientX,
                    startY: e.clientY,
                    view: pendingViewRef.current ?? mapGeometry.view,
                    moved: false,
                  };
                  setIsPanning(true);
                }
              }}
              onPointerMove={(e) => {
                const drag = panDragRef.current;
                if (!drag || drag.pointerId !== e.pointerId) return;
                if (e.buttons === 0) {
                  // The button was released outside our knowledge (lost capture, Alt-Tab): stop panning
                  panDragRef.current = null;
                  setIsPanning(false);
                  return;
                }
                // Ignore sub-3px jitter so a plain click never counts as a pan
                if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 3) return;
                drag.moved = true;
                scheduleMapView({
                  cx: drag.view.cx - (e.clientX - drag.startX) * drag.view.upp,
                  cy: drag.view.cy + (e.clientY - drag.startY) * drag.view.upp,
                  upp: drag.view.upp,
                });
              }}
              onPointerUp={(e) => {
                if (panDragRef.current?.pointerId !== e.pointerId) return;
                panDragRef.current = null;
                setIsPanning(false);
                e.currentTarget.releasePointerCapture?.(e.pointerId);
              }}
              onPointerCancel={() => {
                panDragRef.current = null;
                setIsPanning(false);
              }}
              onLostPointerCapture={() => {
                panDragRef.current = null;
                setIsPanning(false);
              }}
            >
              {analysis.parts.length === 0 ? (
                <div className="split-empty-map" data-testid="split-empty-state">
                  <div className="split-empty-icon">⬡</div>
                  <h4>{da ? 'Ingen emner fundet endnu' : 'No parts detected yet'}</h4>
                  <p>
                    {activeSourceId === 'active-selection'
                      ? da
                        ? 'Din markering indeholder ingen geometri-emner. Skift til hele den aktive tegning, eller indlæs en ekstern fil.'
                        : 'Your selection contains no part geometry. Switch to the whole active drawing or load an external CAD file.'
                      : da
                        ? 'Træk en DXF/DWG/F2D/SVG-fil med flere emner hertil, eller tilpas lagfilter og gruppering under fanen "Detektion & Kunderegler".'
                        : 'Drop a multi-part DXF/DWG/F2D/SVG customer file here, or adjust layer filters & grouping under "Detection & Rules".'}
                  </p>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                    {activeSourceId === 'active-selection' && (
                      <button
                        type="button"
                        className="btn-primary"
                        onClick={() => switchSource('active-all')}
                      >
                        {da ? 'Analysér hele tegningen' : 'Analyze Whole Drawing'}
                      </button>
                    )}
                    <button
                      type="button"
                      className={activeSourceId === 'active-selection' ? 'btn-secondary' : 'btn-primary'}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      {da ? 'Indlæs CAD-fil(er)…' : 'Load CAD File(s)…'}
                    </button>
                  </div>
                </div>
              ) : (
                <svg
                  className="split-map-svg"
                  viewBox={mapGeometry.viewBox}
                  preserveAspectRatio="xMidYMid meet"
                  role="img"
                  aria-label={da ? 'Interaktivt kort over fundne emner og tekster' : 'Interactive map of detected parts and texts'}
                >
                  {/* Frames, parts and text markers: skipped while panning (only the viewBox changes) */}
                  <RenderGate
                    // Reads new state here? Add it to mapLayerGateDeps (or partsTabGateDeps), or it renders stale.
                    deps={mapLayerGateDeps}
                    render={() => (
                      <>
                        {/* Enclosing border frames */}
                        {analysis.frames.map((frame) => (
                          <g key={frame.id} className="split-svg-frame">
                            <title>{formatFrameReason(frame, da)}</title>
                            <rect
                              x={frame.bbox.minX}
                              y={-frame.bbox.maxY}
                              width={Math.max(1e-3, frame.bbox.maxX - frame.bbox.minX)}
                              height={Math.max(1e-3, frame.bbox.maxY - frame.bbox.minY)}
                              fill="none"
                              stroke={frame.ignored ? '#64748b' : partPalette[0]}
                              strokeWidth={1.8}
                              strokeDasharray="6.4 4.8"
                              vectorEffect="non-scaling-stroke"
                            />
                          </g>
                        ))}

                        {/* Parts */}
                        {resolvedParts.map((item, idx) => {
                          const color = partPalette[idx % partPalette.length];
                          const isSel = selectedPartIds.has(item.part.id);
                          const isFocused = focusedResolved?.part.id === item.part.id;
                          const isDimmed = Boolean(focusedResolved) && !isFocused && !isSel;
                          const pointAttrs = partPointAttrs.get(item.part.id);
                          const b = item.part.bbox;
                          const cx = (b.minX + b.maxX) / 2;
                          const cy = -(b.minY + b.maxY) / 2;
                          return (
                            <g
                              key={item.part.id}
                              tabIndex={0}
                              role="button"
                              aria-label={`${da ? 'Emne' : 'Part'} #${item.part.index}: ${item.partName}`}
                              aria-pressed={isSel}
                              data-focused={isFocused ? 'true' : undefined}
                              className={`split-svg-part${isSel ? ' selected' : ''}${isFocused ? ' focused' : ''}${isDimmed ? ' dimmed' : ''}${!item.enabled ? ' disabled' : ''}`}
                              style={{ cursor: reassigningTextId ? 'crosshair' : 'pointer' }}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (reassigningTextId) {
                                  handleAssignText(reassigningTextId, item.part.id);
                                  return;
                                }
                                togglePartSelection(item.part.id, e.ctrlKey || e.metaKey || e.shiftKey, true);
                              }}
                              onDoubleClick={(e) => {
                                e.stopPropagation();
                                if (reassigningTextId) return;
                                setSelectedPartIds(new Set([item.part.id]));
                                selectionFollowsFocusRef.current = true;
                                setFocusedPartId(item.part.id);
                                frameMapOnParts([item.part.id]);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  if (reassigningTextId) {
                                    handleAssignText(reassigningTextId, item.part.id);
                                  } else {
                                    togglePartSelection(item.part.id, e.ctrlKey || e.metaKey || e.shiftKey, true);
                                  }
                                }
                              }}
                            >
                              <title>
                                {`#${item.part.index} ${item.partName} (${item.part.width.toFixed(1)}×${item.part.height.toFixed(1)} ${workingDoc.settings.units})`}
                              </title>
                              <rect
                                x={b.minX}
                                y={-b.maxY}
                                width={Math.max(1e-3, b.maxX - b.minX)}
                                height={Math.max(1e-3, b.maxY - b.minY)}
                                fill={color}
                                fillOpacity={isFocused ? 0.07 : isSel ? 0.2 : item.enabled ? 0.08 : 0.02}
                                stroke={color}
                                strokeOpacity={isFocused ? 0 : isSel ? 1 : item.enabled ? 0.5 : 0.22}
                                strokeWidth={isSel ? 3.4 : 1.2}
                                strokeDasharray={isSel ? undefined : '3.2 3.2'}
                                vectorEffect="non-scaling-stroke"
                              />
                              {pointAttrs?.map((ptsAttr, pi) => {
                                if (!ptsAttr) return null;
                                return (
                                  <polyline
                                    key={pi}
                                    points={ptsAttr}
                                    fill="none"
                                    stroke={color}
                                    strokeOpacity={item.enabled ? 1 : 0.35}
                                    strokeWidth={isSel ? 3.4 : 2.2}
                                    vectorEffect="non-scaling-stroke"
                                  />
                                );
                              })}
                              {/* Numbered part badge */}
                              <circle
                                cx={cx}
                                cy={cy}
                                r={mapGeometry.fontUnit * 0.78}
                                fill={isSel ? color : badgeBg}
                                stroke={color}
                                strokeWidth={1.9}
                                vectorEffect="non-scaling-stroke"
                              />
                              <text
                                x={cx}
                                y={cy}
                                textAnchor="middle"
                                dominantBaseline="central"
                                fill={isSel ? (isLightTheme ? '#ffffff' : '#0c0f13') : color}
                                fontSize={mapGeometry.fontUnit * 0.72}
                                fontWeight="700"
                                fontFamily="monospace"
                              >
                                {item.part.index}
                              </text>
                            </g>
                          );
                        })}

                        {/* Open-outline gaps, on top of the parts: a ring that keeps its size at any zoom, and the gap itself */}
                        {resolvedParts.flatMap((item) => (item.part.openOutline?.gaps ?? []).map((gap) => (
                          <g key={`${item.part.id}:${gap.id}`} className="split-svg-gap" data-testid="split-gap-marker" pointerEvents="none">
                            <circle
                              cx={(gap.from.x + gap.to.x) / 2}
                              cy={-(gap.from.y + gap.to.y) / 2}
                              r={mapGeometry.fontUnit * 0.7}
                              fill="none"
                              stroke={gapColor}
                              strokeWidth={2.4}
                              vectorEffect="non-scaling-stroke"
                            />
                            <line
                              x1={gap.from.x}
                              y1={-gap.from.y}
                              x2={gap.to.x}
                              y2={-gap.to.y}
                              stroke={gapColor}
                              strokeWidth={3.2}
                              vectorEffect="non-scaling-stroke"
                            />
                          </g>
                        )))}

                        {/* Text links & clickable text markers */}
                        {showTextLinks &&
                          analysis.texts.map((t) => {
                            const pIdx = t.assignedPartId ? partIndexById.get(t.assignedPartId) : undefined;
                            const part = pIdx !== undefined ? analysis.parts[pIdx] : undefined;
                            const color = pIdx !== undefined ? partPalette[pIdx % partPalette.length] : unassignedColor;
                            const tx = t.anchor.x;
                            const ty = -t.anchor.y;
                            const isPickingThis = reassigningTextId === t.id;
                            const pCx = part ? (part.bbox.minX + part.bbox.maxX) / 2 : tx;
                            const pCy = part ? -(part.bbox.minY + part.bbox.maxY) / 2 : ty;
                            const firstLine = t.cleanText.split('\n')[0];
                            const previewShort = firstLine.length > 18 ? `${firstLine.slice(0, 17)}…` : firstLine;
                            const pillW = Math.max(mapGeometry.fontUnit * 2.1, previewShort.length * mapGeometry.fontUnit * 0.38 + mapGeometry.fontUnit * 0.7);
                            return (
                              <g
                                key={t.id}
                                tabIndex={0}
                                role="button"
                                aria-label={`${da ? 'Tekst' : 'Text'}: ${t.cleanText}`}
                                style={{ cursor: 'pointer' }}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setReassigningTextId((cur) => (cur === t.id ? null : t.id));
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    setReassigningTextId((cur) => (cur === t.id ? null : t.id));
                                  }
                                }}
                              >
                                <title>{t.cleanText}</title>
                                {part && (
                                  <line
                                    x1={tx}
                                    y1={ty}
                                    x2={pCx}
                                    y2={pCy}
                                    stroke={color}
                                    strokeOpacity={0.75}
                                    strokeWidth={1.5}
                                    strokeDasharray="4 3.2"
                                    vectorEffect="non-scaling-stroke"
                                    // The link line ends at the part's centre: it must never steal clicks meant for the part
                                    pointerEvents="none"
                                  />
                                )}
                                <rect
                                  x={tx - mapGeometry.fontUnit * 0.45}
                                  y={ty - mapGeometry.fontUnit * 0.48}
                                  width={pillW}
                                  height={mapGeometry.fontUnit * 0.98}
                                  rx={mapGeometry.fontUnit * 0.22}
                                  fill={isPickingThis ? unassignedColor : badgeBg}
                                  stroke={color}
                                  strokeWidth={isPickingThis ? 2.9 : 1.6}
                                  vectorEffect="non-scaling-stroke"
                                />
                                <text
                                  x={tx - mapGeometry.fontUnit * 0.16}
                                  y={ty + mapGeometry.fontUnit * 0.03}
                                  dominantBaseline="central"
                                  fill={isPickingThis ? '#0c0f13' : color}
                                  fontSize={mapGeometry.fontUnit * 0.56}
                                  fontWeight="600"
                                  fontFamily="monospace"
                                >
                                  {previewShort}
                                </text>
                              </g>
                            );
                          })}
                      </>
                    )}
                  />

                  {/* Focus halo around the part being inspected (drawn on top, never intercepts clicks) */}
                  {focusedResolved && (() => {
                    const b = focusedResolved.part.bbox;
                    const pad = mapGeometry.view.upp * 10;
                    return (
                      <rect
                        key={focusedResolved.part.id}
                        className="split-svg-focus-halo"
                        data-testid="split-map-focus-halo"
                        x={b.minX - pad}
                        y={-b.maxY - pad}
                        width={Math.max(1e-6, b.maxX - b.minX) + pad * 2}
                        height={Math.max(1e-6, b.maxY - b.minY) + pad * 2}
                        rx={mapGeometry.view.upp * 6}
                        fill="none"
                        stroke={focusedColor}
                        strokeWidth={2.5}
                        strokeDasharray="8 5"
                        vectorEffect="non-scaling-stroke"
                        pointerEvents="none"
                      />
                    );
                  })()}
                </svg>
              )}

              {/* Persistent live region so screen readers hear what the map now shows */}
              <span className="split-sr-only" role="status" aria-live="polite" data-testid="split-map-status">
                {mapStatusText}
              </span>

              {/* Chip naming what the map shows (framed group, framed part, or the selected part) with a way back */}
              {(framedGroupCount > 1 || showSelectionGroup || focusedResolved || isZoomedIn) && (
                <div className="split-map-focus-chip" data-testid="split-map-focus-chip">
                  {framedGroupCount > 1 ? (
                    <span className="split-map-focus-label">
                      {da ? 'Viser' : 'Viewing'} <strong>{framedGroupCount} {da ? 'valgte emner' : 'selected parts'}</strong>
                    </span>
                  ) : showSelectionGroup ? (
                    <>
                      <span className="split-map-focus-label">
                        <strong>{selectedCount} {da ? 'valgte emner' : 'selected parts'}</strong>
                      </span>
                      <button
                        type="button"
                        className="mini-btn"
                        data-testid="split-zoom-group-btn"
                        onClick={frameSelection}
                        title={da ? 'Zoom kortet ind på de valgte emner' : 'Zoom the map onto the selected parts'}
                      >
                        {da ? 'Zoom til valgte' : 'Zoom to selected'}
                      </button>
                    </>
                  ) : focusedResolved ? (
                    <>
                      <span className="split-map-focus-swatch" style={{ background: focusedColor, color: isLightTheme ? '#ffffff' : '#0c0f13' }} aria-hidden="true">
                        {focusedResolved.part.index}
                      </span>
                      <span className="split-map-focus-label">
                        {focusedWord} <strong>{focusedResolved.partName}</strong>
                        <span className="split-map-focus-dim">
                          {' · '}
                          {focusedResolved.part.width.toFixed(1)}×{focusedResolved.part.height.toFixed(1)} {workingDoc.settings.units}
                        </span>
                      </span>
                      {!isFocusedFramed && (
                        <button
                          type="button"
                          className="mini-btn"
                          data-testid="split-zoom-focused-btn"
                          onClick={() => frameMapOnParts([focusedResolved.part.id])}
                          title={da ? 'Zoom kortet ind på dette emne' : 'Zoom the map onto this part'}
                        >
                          {da ? 'Zoom til emne' : 'Zoom to part'}
                        </button>
                      )}
                    </>
                  ) : (
                    <span className="split-map-focus-label">{zoomLabel}</span>
                  )}
                  {/* Only a selection label on the overview: there is nothing to go back from */}
                  {(focusedResolved || isZoomedIn || framedGroupCount > 0) && (
                    <button
                      type="button"
                      className="mini-btn"
                      data-testid="split-show-all-btn"
                      onClick={showAllParts}
                      title={da ? 'Tilbage til oversigten over alle emner (Esc)' : 'Back to the overview of all parts (Esc)'}
                    >
                      ← {da ? 'Alle emner' : 'All parts'}
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Close-up preview of the focused part */}
            {showCloseUp && analysis.parts.length > 0 && (
              focusedResolved && closeUp ? (
                <section
                  className="split-closeup"
                  data-testid="split-closeup"
                  aria-label={da ? `Nærbillede af emne #${focusedResolved.part.index}` : `Close-up of part #${focusedResolved.part.index}`}
                >
                  <div className="split-closeup-view">
                    <svg
                      className="split-closeup-svg"
                      data-testid="split-closeup-svg"
                      viewBox={closeUp.viewBox}
                      preserveAspectRatio="xMidYMid meet"
                      role="img"
                      aria-label={da
                        ? `Tegning af ${focusedResolved.partName}, ${focusedResolved.part.holeCount} ${focusedResolved.part.holeCount === 1 ? 'hul' : 'huller'}`
                        : `Drawing of ${focusedResolved.partName}, ${focusedResolved.part.holeCount} ${focusedResolved.part.holeCount === 1 ? 'hole' : 'holes'}`}
                    >
                      {closeUp.lines.map((pts, i) => (
                        <polyline
                          key={i}
                          className="split-closeup-line"
                          points={pts}
                          fill="none"
                          stroke={focusedColor}
                          strokeWidth={1.8}
                          vectorEffect="non-scaling-stroke"
                          strokeLinejoin="round"
                        />
                      ))}
                      {(focusedResolved.part.openOutline?.gaps ?? []).map((gap) => (
                        <g key={gap.id} data-testid="split-closeup-gap-marker">
                          <circle
                            cx={(gap.from.x + gap.to.x) / 2}
                            cy={-(gap.from.y + gap.to.y) / 2}
                            r={closeUp.gapRing}
                            fill="none"
                            stroke={gapColor}
                            strokeWidth={2.2}
                            vectorEffect="non-scaling-stroke"
                          />
                          <line
                            x1={gap.from.x}
                            y1={-gap.from.y}
                            x2={gap.to.x}
                            y2={-gap.to.y}
                            stroke={gapColor}
                            strokeWidth={3.2}
                            vectorEffect="non-scaling-stroke"
                          />
                        </g>
                      ))}
                    </svg>
                  </div>
                  <div className="split-closeup-meta">
                    <div className="split-closeup-title">
                      <span
                        className="split-map-focus-swatch"
                        style={{ background: focusedColor, color: isLightTheme ? '#ffffff' : '#0c0f13' }}
                        aria-hidden="true"
                      >
                        {focusedResolved.part.index}
                      </span>
                      <span title={focusedResolved.partName}>{focusedResolved.partName}</span>
                    </div>
                    <dl className="split-closeup-facts">
                      <dt>{da ? 'Mål' : 'Size'}</dt>
                      <dd>
                        {focusedResolved.part.width.toFixed(1)} × {focusedResolved.part.height.toFixed(1)} {workingDoc.settings.units}
                      </dd>
                      <dt>{da ? 'Huller' : 'Holes'}</dt>
                      <dd data-testid="split-closeup-holes">{focusedResolved.part.holeCount}</dd>
                      {focusedResolved.part.openOutline && (
                        <>
                          <dt>{da ? 'Kontur' : 'Outline'}</dt>
                          <dd className="split-closeup-open" data-testid="split-closeup-outline">⚠ {describeOpenOutline(focusedResolved.part)}</dd>
                        </>
                      )}
                      <dt>{da ? 'Materiale' : 'Material'}</dt>
                      <dd>{[focusedResolved.material, focusedResolved.thickness].filter(Boolean).join(' · ') || '—'}</dd>
                      <dt>{da ? 'Antal' : 'Qty'}</dt>
                      <dd>{focusedResolved.quantity}</dd>
                      <dt>{da ? 'Fil' : 'File'}</dt>
                      <dd><code>{focusedResolved.fileName}</code></dd>
                    </dl>
                    {focusedResolved.matchedTexts.length === 0 ? (
                      <div className="split-muted">{da ? 'Ingen tekst tilknyttet.' : 'No matched text.'}</div>
                    ) : (
                      <ul className="split-closeup-texts" aria-label={da ? 'Tilknyttede tekster' : 'Matched texts'}>
                        {focusedResolved.matchedTexts.map((t) => (
                          <li key={t.id}>
                            <span className="split-text-tag">{formatMatchReasonLabel(t.matchReason, da)}</span>
                            <code>{t.cleanText}</code>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                </section>
              ) : (
                <div className="split-closeup is-empty" data-testid="split-closeup-empty">
                  {da
                    ? 'Klik på en række eller et emne på kortet for at se et nærbillede af tegningen med mål, huller og tekster.'
                    : 'Click a row or a part on the map to see a close-up of its drawing with size, holes and texts.'}
                </div>
              )
            )}

            {/* Frame toggles AND map interaction tip (both always visible!) */}
            <div className="split-map-footer">
              {analysis.frames.length > 0 && (
                <div className="split-frame-bar" style={{ marginBottom: 4 }}>
                  {analysis.frames.map((fr) => (
                    <label key={fr.id} className="split-frame-chip">
                      <input
                        type="checkbox"
                        checked={fr.ignored}
                        onChange={(e) => {
                          setAutoFrozenOnly(false);
                          setOverrides((prev) => ({
                            ...prev,
                            frameIgnoreOverrides: {
                              ...(prev.frameIgnoreOverrides ?? {}),
                              [fr.id]: e.target.checked,
                            },
                          }));
                        }}
                      />
                      <span>
                        {fr.autoSuggested && !fr.ignored
                          ? da ? 'Mulig yderramme (beholdt — afkryds for at ignorere)' : 'Possible border frame (kept — check to ignore)'
                          : fr.reasonCode === 'title-block'
                            ? da ? 'Ignorér tegningshoved' : 'Ignore title block'
                            : fr.reasonCode === 'parts-list'
                              ? da ? 'Ignorér stykliste' : 'Ignore parts list'
                              : da ? 'Ignorér yderramme' : 'Ignore border frame'}
                        {fr.reasonCode !== 'title-block' && fr.reasonCode !== 'parts-list' && ` (${formatFrameReason(fr, da)})`}
                      </span>
                    </label>
                  ))}
                </div>
              )}
              <span
                className="split-map-hint"
                title={da
                  ? 'Klik på en række for at zoome til emnet (↑/↓ skifter, mellemrum vælger til samling) · Dobbeltklik et emne for zoom · Esc går tilbage til alle emner · Rul for zoom · Træk baggrund eller midterknap for pan · Ctrl-klik 2+ emner for at samle · Klik på en tekstboks for at flytte den'
                  : 'Click a row to zoom to that part (↑/↓ to step, Space to pick for merge) · Double-click a part to zoom · Esc returns to all parts · Scroll to zoom · Drag background or middle mouse to pan · Ctrl-click 2+ parts to merge · Click a text badge to reassign'}
              >
                {da
                  ? 'Tip: Klik på en række for at zoome til emnet (↑/↓ skifter, mellemrum vælger til samling) · Dobbeltklik et emne for zoom · Esc går tilbage til alle emner · Rul for zoom · Træk baggrund eller midterknap for pan · Ctrl-klik 2+ emner for at samle · Klik på en tekstboks for at flytte den'
                  : 'Tip: Click a row to zoom to that part (↑/↓ to step, Space to pick for merge) · Double-click a part to zoom · Esc returns to all parts · Scroll to zoom · Drag background or middle mouse to pan · Ctrl-click 2+ parts to merge · Click a text badge to reassign'}
              </span>
            </div>
          </div>

          {/* Draggable splitter between map and parts list (mouse drag, arrow keys, double-click resets) */}
          <div
            className={`split-resizer${isResizing ? ' is-dragging' : ''}`}
            data-testid="split-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label={da ? 'Justér bredden af kort og emneliste' : 'Resize map and parts list'}
            aria-valuemin={Math.round(shareBounds.min * 100)}
            aria-valuemax={Math.round(shareBounds.max * 100)}
            aria-valuenow={Math.round(effectiveMapShare * 100)}
            tabIndex={0}
            title={da ? 'Træk for at ændre bredden · dobbeltklik nulstiller' : 'Drag to resize · double-click to reset'}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.preventDefault();
              e.currentTarget.setPointerCapture?.(e.pointerId);
              setIsResizing(true);
            }}
            onPointerMove={(e) => {
              if (!isResizing || !bodyRef.current) return;
              if (e.buttons === 0) {
                endResize();
                return;
              }
              const r = bodyRef.current.getBoundingClientRect();
              if (r.width <= 0) return;
              const bounds = mapShareBounds(r.width);
              pendingShareRef.current = Math.max(bounds.min, Math.min(bounds.max, (e.clientX - r.left) / r.width));
              if (shareRafRef.current === null) {
                shareRafRef.current = requestAnimationFrame(() => {
                  shareRafRef.current = null;
                  if (pendingShareRef.current !== null) setMapShare(pendingShareRef.current);
                  pendingShareRef.current = null;
                });
              }
            }}
            onPointerUp={(e) => {
              endResize();
              e.currentTarget.releasePointerCapture?.(e.pointerId);
            }}
            onPointerCancel={endResize}
            onLostPointerCapture={endResize}
            onDoubleClick={() => setMapShare(DEFAULT_MAP_SHARE)}
            onKeyDown={(e) => {
              let next: number | null = null;
              if (e.key === 'ArrowLeft') next = effectiveMapShare - 0.03;
              else if (e.key === 'ArrowRight') next = effectiveMapShare + 0.03;
              else if (e.key === 'Home') next = shareBounds.min;
              else if (e.key === 'End') next = shareBounds.max;
              if (next === null) return;
              e.preventDefault();
              setMapShare(Math.max(shareBounds.min, Math.min(shareBounds.max, next)));
            }}
          />

          {/* RIGHT PANE: Tabbed Workbench */}
          <div className="split-work-pane">
            <div className="split-tabs" role="tablist">
              <button
                type="button"
                role="tab"
                data-testid="split-tab-parts"
                aria-selected={activeTab === 'parts'}
                className={`split-tab-btn${activeTab === 'parts' ? ' active' : ''}`}
                onClick={() => setActiveTab('parts')}
              >
                {da ? `1. Emner & Tekst (${analysis.parts.length})` : `1. Parts & Text (${analysis.parts.length})`}
              </button>
              <button
                type="button"
                role="tab"
                data-testid="split-tab-rules"
                aria-selected={activeTab === 'rules'}
                className={`split-tab-btn${activeTab === 'rules' ? ' active' : ''}`}
                onClick={() => setActiveTab('rules')}
              >
                {da ? '2. Detektion & Kunderegler' : '2. Detection & Rules'}
              </button>
              <button
                type="button"
                role="tab"
                data-testid="split-tab-export"
                aria-selected={activeTab === 'export'}
                className={`split-tab-btn${activeTab === 'export' ? ' active' : ''}`}
                onClick={() => setActiveTab('export')}
              >
                {da ? '3. Egenskaber & Eksport' : '3. Properties & Export'}
              </button>
            </div>

            <div className="split-tab-content">
              {/* TAB 1: PARTS & METADATA */}
              {activeTab === 'parts' && (
                <RenderGate
                  // Reads new state here? Add it to partsTabGateDeps, or the list renders stale.
                  deps={partsTabGateDeps}
                  render={() => (
                    <div className="split-parts-panel">
                      <div className="split-quick-bar">
                        <div className="split-quick-checks">
                          <button
                            type="button"
                            className="mini-btn"
                            onClick={() => {
                              setAutoFrozenOnly(false);
                              const next: Record<string, SplitPartUserEdit> = { ...partEdits };
                              for (const p of analysis.parts) next[p.id] = { ...(next[p.id] ?? {}), enabled: true };
                              setPartEdits(next);
                            }}
                          >
                            {da ? 'Alle' : 'All'}
                          </button>
                          <button
                            type="button"
                            className="mini-btn"
                            onClick={() => {
                              setAutoFrozenOnly(false);
                              const next: Record<string, SplitPartUserEdit> = { ...partEdits };
                              for (const p of analysis.parts) next[p.id] = { ...(next[p.id] ?? {}), enabled: false };
                              setPartEdits(next);
                            }}
                          >
                            {da ? 'Ingen' : 'None'}
                          </button>
                          {hasUnsavedOverrides && (
                            <button
                              type="button"
                              className="mini-btn"
                              onClick={() => {
                                setAutoFrozenOnly(false);
                                setOverrides({});
                                setPartEdits({});
                                setSelectedPartIds(new Set());
                                selectionFollowsFocusRef.current = true;
                                setFramedIds(null);
                                setConfirmClosePending(false);
                              }}
                              title={da ? 'Nulstil manuelle rettelser, sammenlægninger og tekstkoblinger' : 'Reset all manual edits, merges, and text reassignments'}
                            >
                              ↺ {da ? 'Nulstil' : 'Reset'}
                            </button>
                          )}
                          {unassignedTexts.length > 0 && (
                            <button
                              type="button"
                              className="mini-btn split-sheet-notes-btn"
                              aria-controls="split-sheet-notes"
                              onClick={() => {
                                setShowUnassignedDrawer(true);
                                sheetNotesButtonRef.current?.scrollIntoView({ block: 'start' });
                                sheetNotesButtonRef.current?.focus({ preventScroll: true });
                              }}
                            >
                              {da ? `Arknoter (${unassignedTexts.length})` : `Sheet Notes (${unassignedTexts.length})`}
                            </button>
                          )}
                        </div>
                        <label className="split-quick-action">
                          <span>{da ? 'Tekst:' : 'Text:'}</span>
                          <select
                            data-testid="split-quick-text-action"
                            value={profile.textAction}
                            onChange={(e) => updateProfile({ textAction: e.target.value as SplitTextAction })}
                          >
                            <option value="move-to-property">
                              {da ? `Slet & flyt til "${profile.freeFieldName || 'PartInfo'}"` : `Delete & move to "${profile.freeFieldName || 'PartInfo'}"`}
                            </option>
                            <option value="delete-only">
                              {da ? 'Slet tekst helt (kun geometri)' : 'Delete text completely (geometry only)'}
                            </option>
                            <option value="move-to-layer">
                              {da ? `Flyt tekst til lag "${profile.targetTextLayer}"` : `Move text to layer "${profile.targetTextLayer}"`}
                            </option>
                            <option value="keep">
                              {da ? 'Behold tekst i tegningen' : 'Keep text in geometry'}
                            </option>
                          </select>
                        </label>
                      </div>

                      <span id="split-rows-keyboard-hint" className="split-sr-only">
                        {da
                          ? 'Pil op/ned skifter emne og zoomer kortet, Enter zoomer, Mellemrum markerer til sammenlægning, Esc viser alle emner.'
                          : 'Up/Down arrows move between parts and zoom the map, Enter zooms, Space marks for merging, Esc shows all parts.'}
                      </span>
                      <div className={`split-parts-list${resolvedParts.length > 40 ? ' is-long' : ''}`} data-testid="split-parts-list">
                        {resolvedParts.map((item, idx) => {
                          const color = partPalette[idx % partPalette.length];
                          const isSelected = selectedPartIds.has(item.part.id);
                          const isRowFocused = focusedRowIdx === idx;
                          const isExpanded = expandedPartId === item.part.id;
                          const edit = partEdits[item.part.id];
                          // Bind raw draft strings while typing so spaces & backspacing work seamlessly!
                          const rawPartName = edit?.partName !== undefined ? edit.partName : item.part.parsed.partName;
                          const rawMaterial = edit?.material !== undefined ? edit.material : item.part.parsed.material;
                          const rawThickness = edit?.thickness !== undefined ? edit.thickness : item.part.parsed.thickness;
                          const rawQty = edit?.quantityDraft !== undefined ? edit.quantityDraft : String(item.quantity);
                          const rawFreeField = edit?.freeFieldValue !== undefined ? edit.freeFieldValue : item.freeFieldValue;
                          const freeRows = Math.min(3, Math.max(1, rawFreeField.split('\n').length));
                          const isDeleteOnly = item.textAction === 'delete-only';

                          return (
                            <div
                              key={item.part.id}
                              ref={(node) => {
                                if (node) partCardRefs.current.set(item.part.id, node);
                                else partCardRefs.current.delete(item.part.id);
                              }}
                              className={`split-part-card${isSelected ? ' selected' : ''}${isRowFocused ? ' focused' : ''}${!item.enabled ? ' disabled' : ''}`}
                              data-testid={`split-part-row-${item.part.index}`}
                              role="group"
                              aria-label={`${da ? 'Emne' : 'Part'} #${item.part.index}: ${item.partName}`}
                              aria-current={isRowFocused ? 'true' : undefined}
                              aria-describedby="split-rows-keyboard-hint"
                              tabIndex={isRowFocused || (focusedRowIdx < 0 && idx === 0) ? 0 : -1}
                              onKeyDown={(e) => handlePartRowKeyDown(e, idx, item.part.id)}
                              onFocusCapture={(e) => {
                                // Editing a field makes this the close-up part (buttons and checkboxes don't)
                                const t = e.target as Element;
                                if ((isTextEntryElement(t) || t instanceof HTMLSelectElement) && focusedPartId !== item.part.id) {
                                  setFocusedPartId(item.part.id);
                                }
                              }}
                              onClick={(e) => {
                                if ((e.target as HTMLElement).closest('input, select, button, textarea, label')) return;
                                focusPartFromList(item.part.id, e.ctrlKey || e.metaKey || e.shiftKey);
                              }}
                            >
                              <div className="split-part-card-top">
                                <input
                                  type="checkbox"
                                  checked={item.enabled}
                                  aria-label={`${da ? 'Medtag emne' : 'Include part'} ${item.part.index}`}
                                  onChange={(e) => updatePartEdit(item.part.id, { enabled: e.target.checked })}
                                />
                                <button
                                  type="button"
                                  className={`split-swatch-btn${isSelected ? ' selected' : ''}`}
                                  style={{ background: color }}
                                  aria-pressed={isSelected}
                                  title={da ? 'Vælg/fravælg til sammenlægning (Merge)' : 'Toggle selection for Merge'}
                                  onClick={() => toggleMergeSelection(item.part.id)}
                                >
                                  {item.part.index}
                                </button>
                                <input
                                  type="text"
                                  className="split-input-name"
                                  aria-label={`${da ? 'Emnenavn' : 'Part name'} ${item.part.index}`}
                                  value={rawPartName}
                                  onChange={(e) => updatePartEdit(item.part.id, { partName: e.target.value })}
                                  onBlur={() => {
                                    if (edit?.partName !== undefined) {
                                      const cleaned = edit.partName.trim();
                                      updatePartEdit(item.part.id, {
                                        partName: cleaned || `Part_${String(item.part.index).padStart(2, '0')}`,
                                      });
                                    }
                                  }}
                                  placeholder={da ? 'Emnenavn' : 'Part name'}
                                />
                                <span className="split-dim-badge" title={da ? 'Mål (B × H)' : 'Bounding box size'}>
                                  {item.part.width.toFixed(1)}×{item.part.height.toFixed(1)} {workingDoc.settings.units}
                                  {item.part.holeCount > 0 ? ` · ${item.part.holeCount}h` : ''}
                                </span>
                                <button
                                  type="button"
                                  className="mini-btn"
                                  onClick={() => setExpandedPartId(isExpanded ? null : item.part.id)}
                                  title={da ? 'Vis tilknyttede tekster og egenskaber' : 'Show matched texts & properties'}
                                >
                                  {item.matchedTexts.length} {da ? 'tekst' : 'txt'} {isExpanded ? '▾' : '▸'}
                                </button>
                              </div>

                              {item.part.openOutline && (
                                <div className="split-gap-warning" role="note" data-testid={`split-gap-warning-${item.part.index}`}>
                                  <span>⚠ {describeOpenOutline(item.part)}</span>
                                  <button
                                    type="button"
                                    className="mini-btn"
                                    data-testid={`split-show-gap-btn-${item.part.index}`}
                                    onClick={() => frameMapOnGaps(item.part.id, item.part.openOutline?.gaps ?? [])}
                                    title={da ? 'Zoom kortet ind på mellemrummet' : 'Zoom the map onto the gap'}
                                  >
                                    {da ? 'Vis' : 'Show'}
                                  </button>
                                  <button
                                    type="button"
                                    className="mini-btn"
                                    data-testid={`split-close-gaps-btn-${item.part.index}`}
                                    onClick={() => closeOutlineGapsOf([item.part])}
                                    title={da
                                      ? 'Tegn en ret linje over mellemrummet (på konturens lag), så hullerne hører til pladen. Kan fortrydes.'
                                      : 'Draw a straight line across the gap (on the outline\'s layer) so the holes belong to the plate. Undoable.'}
                                  >
                                    {(item.part.openOutline?.gaps.length ?? 0) === 1 ? (da ? 'Luk mellemrum' : 'Close gap') : (da ? 'Luk mellemrummene' : 'Close gaps')}
                                  </button>
                                </div>
                              )}

                              <div className="split-part-fields">
                                <label>
                                  <span>{da ? 'Materiale' : 'Material'}</span>
                                  <input
                                    type="text"
                                    value={rawMaterial}
                                    placeholder="S235 / 304 / Alu"
                                    onChange={(e) => updatePartEdit(item.part.id, { material: e.target.value })}
                                    onBlur={() => {
                                      if (edit?.material !== undefined) {
                                        updatePartEdit(item.part.id, { material: edit.material.trim() });
                                      }
                                    }}
                                  />
                                </label>
                                <label className="narrow">
                                  <span>{da ? 'Tykkelse' : 'Thick.'}</span>
                                  <input
                                    type="text"
                                    value={rawThickness}
                                    placeholder="5mm"
                                    onChange={(e) => updatePartEdit(item.part.id, { thickness: e.target.value })}
                                    onBlur={() => {
                                      if (edit?.thickness !== undefined) {
                                        updatePartEdit(item.part.id, { thickness: edit.thickness.trim() });
                                      }
                                    }}
                                  />
                                </label>
                                <label className="tiny">
                                  <span>{da ? 'Antal' : 'Qty'}</span>
                                  <input
                                    type="number"
                                    min={1}
                                    max={99999}
                                    value={rawQty}
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      const parsed = parseInt(raw, 10);
                                      updatePartEdit(item.part.id, {
                                        quantityDraft: raw,
                                        ...(Number.isFinite(parsed) && parsed >= 1 ? { quantity: parsed } : {}),
                                      });
                                    }}
                                    onBlur={() => {
                                      const parsed = parseInt(rawQty, 10);
                                      const valid = Number.isFinite(parsed) && parsed >= 1 ? parsed : 1;
                                      updatePartEdit(item.part.id, { quantity: valid, quantityDraft: undefined });
                                    }}
                                  />
                                </label>
                              </div>

                              {isDeleteOnly ? (
                                <div className="split-muted" style={{ fontSize: 11 }}>
                                  {da
                                    ? 'Tekst slettes helt — intet frit egenskabsfelt skrives.'
                                    : 'Text deleted completely — no custom property field written.'}
                                </div>
                              ) : (
                                <div className="split-part-free-row">
                                  <label>
                                    <span>{profile.freeFieldName.trim() || 'PartInfo'}</span>
                                    <textarea
                                      rows={freeRows}
                                      data-testid={`split-part-freefield-${item.part.index}`}
                                      value={rawFreeField}
                                      placeholder={da ? 'Frit egenskabsfelt…' : 'Free property field…'}
                                      onChange={(e) => updatePartEdit(item.part.id, { freeFieldValue: e.target.value })}
                                    />
                                  </label>
                                </div>
                              )}

                              <div className="split-part-filename" title={item.fileName}>
                                <span>→</span>
                                <code>{item.fileName}</code>
                              </div>

                              {isExpanded && (
                                <div className="split-part-expanded">
                                  <div className="split-expanded-row">
                                    <span>{da ? 'Teksthandling for dette emne:' : 'Text action override:'}</span>
                                    <select
                                      value={partEdits[item.part.id]?.textActionOverride ?? 'default'}
                                      onChange={(e) =>
                                        updatePartEdit(item.part.id, {
                                          textActionOverride: e.target.value as SplitPartUserEdit['textActionOverride'],
                                        })
                                      }
                                    >
                                      <option value="default">
                                        {da
                                          ? `Standard (${formatTextActionLabel(profile.textAction, true)})`
                                          : `Default (${formatTextActionLabel(profile.textAction, false)})`}
                                      </option>
                                      <option value="move-to-property">{formatTextActionLabel('move-to-property', da)}</option>
                                      <option value="delete-only">{formatTextActionLabel('delete-only', da)}</option>
                                      <option value="move-to-layer">{formatTextActionLabel('move-to-layer', da)}</option>
                                      <option value="keep">{formatTextActionLabel('keep', da)}</option>
                                    </select>
                                  </div>
                                  {item.matchedTexts.length === 0 ? (
                                    <div className="split-muted">
                                      {da ? 'Ingen tekst tilknyttet dette emne.' : 'No text matched to this part.'}
                                    </div>
                                  ) : (
                                    <div className="split-matched-texts">
                                      {item.matchedTexts.map((t) => (
                                        <div key={t.id} className="split-text-item-row">
                                          <span className="split-text-tag">{formatMatchReasonLabel(t.matchReason, da)}</span>
                                          <span className="split-text-body" title={t.cleanText}>{t.cleanText}</span>
                                          <select
                                            aria-label={`${da ? 'Flyt tekst' : 'Reassign text'} ${t.cleanText}`}
                                            value={item.part.id}
                                            onChange={(e) =>
                                              handleAssignText(t.id, e.target.value === '__UNASSIGN__' ? null : e.target.value)
                                            }
                                          >
                                            <option value="__UNASSIGN__">{da ? '— Fjern kobling —' : '— Unassign —'}</option>
                                            {analysis.parts.map((p) => (
                                              <option key={p.id} value={p.id}>
                                                #{p.index} {partEdits[p.id]?.partName ?? p.parsed.partName}
                                              </option>
                                            ))}
                                          </select>
                                        </div>
                                      ))}
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {/* Unassigned / Global Texts Drawer with 1-click "Apply to All" */}
                      {unassignedTexts.length > 0 && (
                        <div className="split-unassigned-box" id="split-sheet-notes">
                          <button
                            ref={sheetNotesButtonRef}
                            type="button"
                            className="split-unassigned-hdr"
                            aria-expanded={showUnassignedDrawer}
                            onClick={() => setShowUnassignedDrawer((v) => !v)}
                          >
                            <span>
                              {da
                                ? `Ikke-tilknyttede tekster / arknoter (${unassignedTexts.length})`
                                : `Unassigned Texts / Sheet Notes (${unassignedTexts.length})`}
                            </span>
                            <span>{showUnassignedDrawer ? '▾' : '▸'}</span>
                          </button>
                          {showUnassignedDrawer && (
                            <div className="split-unassigned-list">
                              {unassignedTexts.map((t) => (
                                <div key={t.id} className="split-text-item-row split-text-item-unassigned">
                                  <span className="split-text-tag warn">{t.layer}</span>
                                  <span className="split-text-body" title={t.cleanText}>{t.cleanText}</span>
                                  <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                                    {analysis.parts.length > 0 && (
                                      <button
                                        type="button"
                                        className="mini-btn"
                                        title={da ? 'Anvend materiale/tykkelse/note fra denne arknote på alle emner' : 'Apply material/thickness/note from this sheet note to all parts'}
                                        onClick={() => handleApplySheetNoteToAll(t)}
                                      >
                                        {da ? 'Alle' : 'All'}
                                      </button>
                                    )}
                                    <select
                                      aria-label={`${da ? 'Tilknyt tekst' : 'Assign unassigned text'} ${t.cleanText}`}
                                      value="__UNASSIGN__"
                                      onChange={(e) =>
                                        handleAssignText(t.id, e.target.value === '__UNASSIGN__' ? null : e.target.value)
                                      }
                                    >
                                      <option value="__UNASSIGN__">{da ? 'Ignoreret (arknote)' : 'Ignored (sheet note)'}</option>
                                      {analysis.parts.map((p) => (
                                        <option key={p.id} value={p.id}>
                                          → #{p.index} {partEdits[p.id]?.partName ?? p.parsed.partName}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                />
              )}

              {/* TAB 2: DETECTION & CUSTOMER RULES */}
              {activeTab === 'rules' && (
                <div className="split-settings-panel">
                  {/* Customer Profile Save/Import/Export */}
                  <div className="split-section">
                    <div className="split-section-title">{da ? 'Kundeprofiler (genbrug pr. kunde)' : 'Customer Profiles (Save per Customer)'}</div>
                    <div className="split-btn-row">
                      <button type="button" className="mini-btn accent" onClick={() => setShowSaveProfileRow((v) => !v)}>
                        {da ? 'Gem som kundeprofil…' : 'Save as Customer Profile…'}
                      </button>
                      {isCustomProfileSelected && (
                        <button type="button" className="mini-btn" onClick={handleDeleteCustomProfile}>
                          {da ? 'Slet profil' : 'Delete Profile'}
                        </button>
                      )}
                      <button type="button" className="mini-btn" onClick={handleExportProfileJson}>
                        {da ? 'Eksportér JSON' : 'Export JSON'}
                      </button>
                      <button type="button" className="mini-btn" onClick={() => profileImportRef.current?.click()}>
                        {da ? 'Importér JSON' : 'Import JSON'}
                      </button>
                    </div>
                    {showSaveProfileRow && (
                      <div className="split-inline-save">
                        <input
                          type="text"
                          data-testid="split-profile-name-input"
                          placeholder={da ? 'Fx "Kunde A - Pos/Mat/Stk"' : 'e.g. "Customer A - Laser Sheet"'}
                          value={saveProfileName}
                          onChange={(e) => setSaveProfileName(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleSaveCustomProfile();
                          }}
                        />
                        <button type="button" className="btn-primary" disabled={!saveProfileName.trim()} onClick={handleSaveCustomProfile}>
                          {da ? 'Gem' : 'Save'}
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Geometry Detection */}
                  <div className="split-section">
                    <div className="split-section-title">{da ? 'Emne-detektion & gruppering' : 'Part Detection & Grouping'}</div>
                    <div className="split-form-grid">
                      <label>
                        <span>{da ? 'Grupperingsmetode' : 'Detection Mode'}</span>
                        <select
                          data-testid="split-detection-mode"
                          value={profile.detectionMode}
                          onChange={(e) => updateProfile({ detectionMode: e.target.value as SplitDetectionMode })}
                        >
                          <option value="contours-and-proximity">{da ? 'Auto: Konturer + Huller + Nærhed' : 'Auto: Contours + Holes + Proximity'}</option>
                          <option value="proximity-clusters">{da ? 'Nærhedsklynger (åbne profiler / bukkelinjer)' : 'Proximity Clusters (open profiles / bend lines)'}</option>
                          <option value="by-block">{da ? 'Pr. blok-indsættelse (INSERT)' : 'By Block Insert (INSERT)'}</option>
                          <option value="by-layer">{da ? 'Pr. CAD-lag' : 'By CAD Layer'}</option>
                        </select>
                      </label>
                      <label>
                        <span>{da ? `Nærhedsafstand (${workingDoc.settings.units}, 0=auto)` : `Proximity Gap (${workingDoc.settings.units}, 0=auto)`}</span>
                        <input
                          type="number"
                          min={0}
                          step={0.5}
                          value={profile.proximityGap}
                          onChange={(e) => {
                            const v = parseFloat(e.target.value);
                            updateProfile({ proximityGap: Number.isFinite(v) && v >= 0 ? v : 0 });
                          }}
                        />
                      </label>
                    </div>
                    <div className="split-check-grid">
                      <label className="split-inline-check">
                        <input type="checkbox" checked={profile.groupHoles} onChange={(e) => updateProfile({ groupHoles: e.target.checked })} />
                        <span>{da ? 'Gruppér indre huller med ydre kontur' : 'Group interior holes with outer contour'}</span>
                      </label>
                      <label className="split-inline-check">
                        <input type="checkbox" checked={profile.autoChainOpenContours} onChange={(e) => updateProfile({ autoChainOpenContours: e.target.checked })} />
                        <span>{da ? 'Saml løse linjer/buer til lukkede emner' : 'Chain open LINE/ARC contours'}</span>
                      </label>
                      <label className="split-inline-check">
                        <input type="checkbox" checked={profile.resolveBlocks} onChange={(e) => updateProfile({ resolveBlocks: e.target.checked })} />
                        <span>{da ? 'Opløs blokke (INSERT)' : 'Resolve Block Inserts'}</span>
                      </label>
                      <label className="split-inline-check">
                        <input type="checkbox" checked={profile.ignoreEnclosingFrames} onChange={(e) => updateProfile({ ignoreEnclosingFrames: e.target.checked })} />
                        <span>{da ? 'Ignorér ydre tegningsramme automatisk' : 'Auto-ignore enclosing border frame'}</span>
                      </label>
                      <label className="split-inline-check">
                        <input type="checkbox" checked={Boolean(profile.keepDimensions)} onChange={(e) => updateProfile({ keepDimensions: e.target.checked })} />
                        <span>{da ? 'Behold målsætninger i eksporterede filer' : 'Keep dimension entities in exported parts'}</span>
                      </label>
                    </div>
                  </div>

                  {/* Layer Filter */}
                  <div className="split-section">
                    <div className="split-section-title">{da ? 'Lagfilter (klik for at inkludere/ekskludere geometri & tekst)' : 'Layer Filter (click to include/exclude geometry & text)'}</div>
                    <div className="split-layer-chips">
                      {analysis.layerStats.map((ls) => (
                        <button
                          key={ls.name}
                          type="button"
                          className={`split-layer-chip${ls.excluded ? ' excluded' : ''}`}
                          onClick={() => handleToggleLayerExcluded(ls.name)}
                        >
                          <span>{ls.excluded ? '✕' : '✓'} {ls.name}</span>
                          <small>{ls.entityCount}g / {ls.textCount}t</small>
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Text Association */}
                  <div className="split-section">
                    <div className="split-section-title">{da ? 'Tekst-kobling til emner' : 'Text-to-Part Association'}</div>
                    <div className="split-form-grid">
                      <label>
                        <span>{da ? 'Retningspræference' : 'Direction Preference'}</span>
                        <select
                          value={profile.textDirection}
                          onChange={(e) => updateProfile({ textDirection: e.target.value as SplitTextAssociationDirection })}
                        >
                          <option value="any">{da ? 'Alle retninger (nærmeste)' : 'Any direction (nearest)'}</option>
                          <option value="inside">{da ? 'Kun inde i emnet' : 'Inside part only'}</option>
                          <option value="below">{da ? 'Under emnet' : 'Below part'}</option>
                          <option value="above">{da ? 'Over emnet' : 'Above part'}</option>
                          <option value="right">{da ? 'Til højre for emnet' : 'Right of part'}</option>
                          <option value="left">{da ? 'Til venstre for emnet' : 'Left of part'}</option>
                        </select>
                      </label>
                      <label>
                        <span>
                          {da
                            ? `Maks. søgeafstand (${workingDoc.settings.units})`
                            : `Max Search Distance (${workingDoc.settings.units})`}
                        </span>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                          <label className="split-inline-check" style={{ whiteSpace: 'nowrap' }}>
                            <input
                              type="checkbox"
                              checked={profile.textSearchDistance === 'auto'}
                              onChange={(e) =>
                                updateProfile({
                                  textSearchDistance: e.target.checked ? 'auto' : Math.round(analysis.effectiveSearchDistance),
                                })
                              }
                            />
                            <span>Auto ({analysis.effectiveSearchDistance.toFixed(0)})</span>
                          </label>
                          {profile.textSearchDistance !== 'auto' && (
                            <input
                              type="number"
                              min={0}
                              step={10}
                              value={profile.textSearchDistance}
                              onChange={(e) => {
                                const v = parseFloat(e.target.value);
                                updateProfile({ textSearchDistance: Number.isFinite(v) && v >= 0 ? v : 0 });
                              }}
                            />
                          )}
                        </div>
                      </label>
                    </div>
                    <div className="split-check-grid">
                      <label className="split-inline-check">
                        <input
                          type="checkbox"
                          checked={profile.includeBlockAttributes}
                          onChange={(e) => updateProfile({ includeBlockAttributes: e.target.checked })}
                        />
                        <span>{da ? 'Læs blok-attributter (ATTRIB)' : 'Read Block Attributes (ATTRIB)'}</span>
                      </label>
                      <label className="split-inline-check">
                        <input
                          type="checkbox"
                          checked={profile.includeDimensionsAsText}
                          onChange={(e) => updateProfile({ includeDimensionsAsText: e.target.checked })}
                        />
                        <span>{da ? 'Medtag målsætningstekst (overrides)' : 'Include dimension text overrides'}</span>
                      </label>
                      {activeSourceId === 'active-selection' && (
                        <label className="split-inline-check">
                          <input
                            type="checkbox"
                            checked={Boolean(profile.onlySelectedTexts)}
                            onChange={(e) => updateProfile({ onlySelectedTexts: e.target.checked })}
                          />
                          <span>{da ? 'Kun tekster i markeringen' : 'Only texts inside selection'}</span>
                        </label>
                      )}
                    </div>
                  </div>

                  {/* Customer Text Parsing Rules + Live Preview */}
                  <div className="split-section">
                    <div className="split-section-title">{da ? 'Tolkning af materiale & antal' : 'Material & Quantity Text Parser'}</div>
                    <div className="split-form-grid">
                      <label>
                        <span>{da ? 'Tolkningsmetode' : 'Parse Mode'}</span>
                        <select
                          data-testid="split-parse-mode"
                          value={profile.parseMode}
                          onChange={(e) => updateProfile({ parseMode: e.target.value as SplitTextParseMode })}
                        >
                          <option value="smart-auto">Smart Auto (DK / EN / DE / ISO)</option>
                          <option value="delimiter">{da ? 'Fast opdeling (linjer / separator)' : 'Fixed Delimiter / Line Order'}</option>
                          <option value="custom-regex">{da ? 'Brugerdefineret Regex' : 'Custom Regex Rules'}</option>
                        </select>
                      </label>
                      {profile.parseMode === 'delimiter' && (
                        <label>
                          <span>{da ? 'Separator' : 'Delimiter'}</span>
                          <select
                            value={profile.delimiter}
                            onChange={(e) => updateProfile({ delimiter: e.target.value as SplitCustomerProfile['delimiter'] })}
                          >
                            <option value={'\n'}>{da ? 'Linjeskift (linje 1, 2, 3…)' : 'Newline (Line 1, 2, 3…)'}</option>
                            <option value="/">{da ? 'Skråstreg ( / )' : 'Slash ( / )'}</option>
                            <option value=";">{da ? 'Semikolon ( ; )' : 'Semicolon ( ; )'}</option>
                            <option value=",">{da ? 'Komma ( , )' : 'Comma ( , )'}</option>
                            <option value="|">{da ? 'Lodret streg ( | )' : 'Pipe ( | )'}</option>
                            <option value="-">{da ? 'Bindestreg ( - )' : 'Dash ( - )'}</option>
                          </select>
                        </label>
                      )}
                    </div>

                    {profile.parseMode === 'delimiter' && (
                      <>
                        <div className="split-slot-grid">
                          {profile.delimiterSlots.map((slotVal, slotIdx) => (
                            <label key={slotIdx}>
                              <span>{da ? `Felt ${slotIdx + 1}` : `Slot ${slotIdx + 1}`}</span>
                              <div style={{ display: 'flex', gap: 4 }}>
                                <select
                                  style={{ flex: 1 }}
                                  value={slotVal}
                                  onChange={(e) => {
                                    const next = [...profile.delimiterSlots];
                                    next[slotIdx] = e.target.value as SplitSlotField;
                                    updateProfile({ delimiterSlots: next });
                                  }}
                                >
                                  {SLOT_OPTIONS.map((opt) => (
                                    <option key={opt.value} value={opt.value}>
                                      {da ? opt.labelDa : opt.labelEn}
                                    </option>
                                  ))}
                                </select>
                                {profile.delimiterSlots.length > 1 && (
                                  <button
                                    type="button"
                                    className="mini-btn"
                                    aria-label={`Remove slot ${slotIdx + 1}`}
                                    onClick={() =>
                                      updateProfile({
                                        delimiterSlots: profile.delimiterSlots.filter((_, i) => i !== slotIdx),
                                      })
                                    }
                                  >
                                    ×
                                  </button>
                                )}
                              </div>
                            </label>
                          ))}
                        </div>
                        {profile.delimiterSlots.length < 8 && (
                          <button
                            type="button"
                            className="mini-btn"
                            style={{ marginTop: 6 }}
                            onClick={() =>
                              updateProfile({ delimiterSlots: [...profile.delimiterSlots, 'freeField'] })
                            }
                          >
                            + {da ? 'Tilføj felt' : 'Add Slot'} ({profile.delimiterSlots.length}/8)
                          </button>
                        )}
                      </>
                    )}

                    {profile.parseMode === 'custom-regex' && (
                      <div className="split-form-grid" style={{ marginTop: 8 }}>
                        <label>
                          <span>{da ? 'Emnenavn Regex' : 'Part Name Regex'}</span>
                          <input
                            type="text"
                            placeholder="Pos\s*(\d+)"
                            value={profile.customRegex.partName}
                            onChange={(e) => updateProfile({ customRegex: { ...profile.customRegex, partName: e.target.value } })}
                          />
                        </label>
                        <label>
                          <span>{da ? 'Materiale Regex' : 'Material Regex'}</span>
                          <input
                            type="text"
                            placeholder="(S235|304L?|Alu\s*\d+)"
                            value={profile.customRegex.material}
                            onChange={(e) => updateProfile({ customRegex: { ...profile.customRegex, material: e.target.value } })}
                          />
                        </label>
                        <label>
                          <span>{da ? 'Tykkelse Regex' : 'Thickness Regex'}</span>
                          <input
                            type="text"
                            placeholder="(\d+(?:[.,]\d+)?\s*mm)"
                            value={profile.customRegex.thickness}
                            onChange={(e) => updateProfile({ customRegex: { ...profile.customRegex, thickness: e.target.value } })}
                          />
                        </label>
                        <label>
                          <span>{da ? 'Antal Regex' : 'Quantity Regex'}</span>
                          <input
                            type="text"
                            placeholder="(\d+)\s*(?:stk|x|pcs)"
                            value={profile.customRegex.quantity}
                            onChange={(e) => updateProfile({ customRegex: { ...profile.customRegex, quantity: e.target.value } })}
                          />
                        </label>
                      </div>
                    )}

                    {sampleParsedPart && sampleParsedPart.parsed.rawCombined && (
                      <div className="split-live-parse-box" data-testid="split-live-parse-preview">
                        <div className="split-live-parse-raw">
                          <strong>{da ? `Live-test (Emne #${sampleParsedPart.index}):` : `Live Test (Part #${sampleParsedPart.index}):`}</strong>{' '}
                          <code>{sampleParsedPart.parsed.rawCombined.replace(/\n/g, ' ↵ ')}</code>
                        </div>
                        <div className="split-live-parse-out">
                          <span>{da ? 'Navn' : 'Name'}: <b>{sampleParsedPart.parsed.partName}</b></span>
                          <span>{da ? 'Mat.' : 'Mat'}: <b>{sampleParsedPart.parsed.material || '—'}</b></span>
                          <span>{da ? 'Tyk.' : 'Thk'}: <b>{sampleParsedPart.parsed.thickness || '—'}</b></span>
                          <span>{da ? 'Antal' : 'Qty'}: <b>{sampleParsedPart.parsed.quantity}</b></span>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 3: TEXT ACTION, PROPERTY FIELDS & EXPORT */}
              {activeTab === 'export' && (
                <div className="split-settings-panel">
                  <div className="split-section">
                    <div className="split-section-title">
                      {da ? 'Handling for materiale- & antalstekst ved emnerne' : 'Action for Material & Quantity Text Next to Parts'}
                    </div>
                    <div className="split-radio-cards">
                      {(
                        [
                          {
                            id: 'move-to-property',
                            titleEn: 'Delete from geometry & move to custom property field',
                            titleDa: 'Slet fra geometri & flyt til frit egenskabsfelt',
                            descEn: 'Produces 100% clean cutting geometry and stores extracted text in DXF $CUSTOMPROPERTY (R2010 AC1024) / F2D customProperties.',
                            descDa: 'Giver helt ren skæregeometri og gemmer teksten i DXF $CUSTOMPROPERTY (R2010 AC1024) / F2D-egenskaber.',
                          },
                          {
                            id: 'delete-only',
                            titleEn: 'Delete text completely (clean geometry only)',
                            titleDa: 'Slet tekst helt (kun ren skæregeometri)',
                            descEn: 'Removes matched text entities without embedding custom properties.',
                            descDa: 'Fjerner matchede tekster helt uden at skrive egenskabsfelter.',
                          },
                          {
                            id: 'move-to-layer',
                            titleEn: 'Move text to dedicated non-cutting / etch layer',
                            titleDa: 'Flyt tekst til separat graverings-/infolag',
                            descEn: 'Keeps text on a separate layer (e.g. ETCH) and still writes custom properties.',
                            descDa: 'Beholder tekst på eget lag (fx ETCH) og gemmer også i egenskaber.',
                          },
                          {
                            id: 'keep',
                            titleEn: 'Keep text untouched in geometry',
                            titleDa: 'Behold tekst uændret i tegningen',
                            descEn: 'Keeps matched text as-is alongside the part.',
                            descDa: 'Beholder matchede tekster på deres oprindelige plads.',
                          },
                        ] as const
                      ).map((opt) => (
                        <label
                          key={opt.id}
                          className={`split-radio-card${profile.textAction === opt.id ? ' active' : ''}`}
                        >
                          <input
                            type="radio"
                            name="split-text-action"
                            checked={profile.textAction === opt.id}
                            onChange={() => updateProfile({ textAction: opt.id })}
                          />
                          <div>
                            <strong>{da ? opt.titleDa : opt.titleEn}</strong>
                            <small>{da ? opt.descDa : opt.descEn}</small>
                          </div>
                        </label>
                      ))}
                    </div>

                    {profile.textAction === 'move-to-layer' && (
                      <div className="split-form-grid" style={{ marginTop: 8 }}>
                        <label>
                          <span>{da ? 'Mållag til tekst' : 'Target Text Layer'}</span>
                          <input
                            type="text"
                            value={profile.targetTextLayer}
                            onChange={(e) => updateProfile({ targetTextLayer: e.target.value })}
                            placeholder="ETCH"
                          />
                        </label>
                      </div>
                    )}
                  </div>

                  {/* Free Property Field & Extra Custom Fields */}
                  {profile.textAction !== 'delete-only' && (
                    <div className="split-section">
                      <div className="split-section-title">
                        {da ? 'Frit egenskabsfelt (Custom Property)' : 'Free Property Field (Custom Property)'}
                      </div>
                      <div className="split-form-grid">
                        <label>
                          <span>{da ? 'Feltnavn (frit valg)' : 'Free Field Name'}</span>
                          <input
                            type="text"
                            data-testid="split-free-field-name"
                            value={profile.freeFieldName}
                            onChange={(e) => updateProfile({ freeFieldName: e.target.value })}
                            placeholder="PartInfo / Notes / KundeInfo"
                          />
                        </label>
                        <label>
                          <span>{da ? 'Indholdsskabelon' : 'Field Value Template'}</span>
                          <input
                            type="text"
                            data-testid="split-free-field-template"
                            value={profile.freeFieldTemplate}
                            onChange={(e) => updateProfile({ freeFieldTemplate: e.target.value })}
                            placeholder="{raw}"
                          />
                        </label>
                      </div>
                      <div className="split-token-row">
                        {FREE_FIELD_TOKENS.map((tok) => (
                          <button
                            key={tok}
                            type="button"
                            className="split-token-chip"
                            onClick={() =>
                              updateProfile({
                                freeFieldTemplate: profile.freeFieldTemplate
                                  ? `${profile.freeFieldTemplate} ${tok}`
                                  : tok,
                              })
                            }
                          >
                            {tok}
                          </button>
                        ))}
                      </div>
                      {freeFieldPreview && (
                        <div className="split-preview-line">
                          <span>{da ? 'Eksempel (Emne #1):' : 'Preview (Part #1):'}</span>
                          <code>{profile.freeFieldName || 'PartInfo'} = {freeFieldPreview.replace(/\n/g, ' ↵ ')}</code>
                        </div>
                      )}
                      <label className="split-inline-check" style={{ marginTop: 8 }}>
                        <input
                          type="checkbox"
                          checked={profile.writeStructuredProperties}
                          onChange={(e) => updateProfile({ writeStructuredProperties: e.target.checked })}
                        />
                        <span>
                          {da
                            ? 'Skriv også strukturerede felter (PartName, Material, Thickness, Quantity, PartSize)'
                            : 'Also write structured fields (PartName, Material, Thickness, Quantity, PartSize)'}
                        </span>
                      </label>

                      <div className="split-extra-props">
                        <div className="split-extra-hdr">
                          <span>{da ? 'Ekstra brugerdefinerede felter' : 'Extra Custom Properties'}</span>
                          <button
                            type="button"
                            className="mini-btn"
                            onClick={() =>
                              updateProfile({
                                extraProperties: [...profile.extraProperties, { key: '', value: '' }],
                              })
                            }
                          >
                            + {da ? 'Tilføj felt' : 'Add Field'}
                          </button>
                        </div>
                        {profile.extraProperties.map((ep, idx) => (
                          <div key={idx} className="split-extra-row">
                            <input
                              type="text"
                              placeholder={da ? 'Feltnavn (fx Kunde)' : 'Field key (e.g. Customer)'}
                              value={ep.key}
                              onChange={(e) => {
                                const next = profile.extraProperties.map((x, i) =>
                                  i === idx ? { ...x, key: e.target.value } : x,
                                );
                                updateProfile({ extraProperties: next });
                              }}
                            />
                            <input
                              type="text"
                              placeholder={da ? 'Værdi eller {token}' : 'Value or {token}'}
                              value={ep.value}
                              onChange={(e) => {
                                const next = profile.extraProperties.map((x, i) =>
                                  i === idx ? { ...x, value: e.target.value } : x,
                                );
                                updateProfile({ extraProperties: next });
                              }}
                            />
                            <button
                              type="button"
                              className="mini-btn"
                              aria-label={da ? 'Fjern ekstra felt' : 'Remove extra property'}
                              onClick={() =>
                                updateProfile({
                                  extraProperties: profile.extraProperties.filter((_, i) => i !== idx),
                                })
                              }
                            >
                              ✕
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Format, Origin & Filename */}
                  <div className="split-section">
                    <div className="split-section-title">{da ? 'Filformat, nulpunkt & filnavne' : 'Format, Origin & Filenames'}</div>
                    <div className="split-form-grid">
                      <label>
                        <span>{da ? 'Eksportformat' : 'Export Format'}</span>
                        <select
                          data-testid="split-export-format"
                          value={profile.exportFormat}
                          onChange={(e) => updateProfile({ exportFormat: e.target.value as SplitExportFormat })}
                        >
                          <option value="dxf">
                            {da ? 'DXF (.dxf — med $CUSTOMPROPERTY)' : 'DXF (.dxf — with $CUSTOMPROPERTY)'}
                          </option>
                          <option value="dwg">
                            {da ? 'DWG (.dwg — geometri uden $CUSTOMPROPERTY)' : 'DWG (.dwg — geometry only, no $CUSTOMPROPERTY)'}
                          </option>
                          <option value="f2d">
                            {da ? 'Desk2D-projekt (.f2d — fulde egenskaber)' : 'Desk2D Project (.f2d — full properties)'}
                          </option>
                          <option value="svg">
                            {da ? 'SVG-vektor (.svg — 1:1 med metadata)' : 'SVG Vector (.svg — 1:1 with metadata)'}
                          </option>
                        </select>
                      </label>
                      <label>
                        <span>{da ? 'Koordinat-nulpunkt' : 'Part Origin Alignment'}</span>
                        <select
                          value={profile.originMode}
                          onChange={(e) => updateProfile({ originMode: e.target.value as SplitOriginMode })}
                        >
                          <option value="origin-bottom-left">{da ? 'Flyt bund-venstre til (0, 0)' : 'Move bottom-left to (0, 0)'}</option>
                          <option value="origin-center">{da ? 'Centrér på (0, 0)' : 'Center on (0, 0)'}</option>
                          <option value="keep-world">{da ? 'Behold originale koordinater' : 'Keep original coordinates'}</option>
                        </select>
                      </label>
                    </div>

                    {(() => {
                      // When the global footer banner is already showing (no sidecars), avoid rendering a duplicate Tab 3 banner
                      if (profile.exportFormat !== 'dwg' || dwgFooterAlert !== 'none') return null;
                      const hasAnyPropMeta =
                        enabledParts.some((r) => r.textAction !== 'delete-only' && Object.keys(r.customProperties).length > 0) ||
                        (enabledParts.length === 0 && profile.textAction !== 'delete-only');
                      if (!hasAnyPropMeta) return null;
                      return (
                        <div className="split-notice warn" style={{ marginTop: 8 }} role="note">
                          <span>
                            {da
                              ? 'Bemærk: Binær .dwg gemmer ikke brugerdefinerede egenskabsfelter indeni filen — egenskaber gemmes i BOM CSV / Manifest JSON.'
                              : 'Note: Legacy binary .dwg does not embed custom property fields — custom properties are preserved in BOM CSV / Manifest JSON.'}
                          </span>
                        </div>
                      );
                    })()}

                    <div className="split-form-grid" style={{ marginTop: 8 }}>
                      <label style={{ gridColumn: '1 / -1' }}>
                        <span>{da ? 'Filnavnsskabelon' : 'Filename Template'}</span>
                        <input
                          type="text"
                          data-testid="split-filename-template"
                          value={profile.fileNameTemplate}
                          onChange={(e) => updateProfile({ fileNameTemplate: e.target.value })}
                          placeholder="{part}_{material}_{thickness}_{qty}x"
                        />
                      </label>
                    </div>
                    <div className="split-token-row">
                      {FILENAME_TOKENS.map((tok) => (
                        <button
                          key={tok}
                          type="button"
                          className="split-token-chip"
                          onClick={() =>
                            updateProfile({
                              fileNameTemplate: profile.fileNameTemplate
                                ? `${profile.fileNameTemplate}_${tok}`
                                : tok,
                            })
                          }
                        >
                          {tok}
                        </button>
                      ))}
                    </div>
                    {enabledParts.length > 0 && (
                      <div className="split-preview-line">
                        <span>{da ? 'Eksempler:' : 'Preview:'}</span>
                        <code>
                          {enabledParts
                            .slice(0, 3)
                            .map((r) => r.fileName)
                            .join(', ')}
                          {enabledParts.length > 3 ? ` (+${enabledParts.length - 3})` : ''}
                        </code>
                      </div>
                    )}

                    <div className="split-check-grid" style={{ marginTop: 8 }}>
                      <label className="split-inline-check">
                        <input
                          type="checkbox"
                          checked={profile.includeBomCsv}
                          onChange={(e) => updateProfile({ includeBomCsv: e.target.checked })}
                        />
                        <span>{da ? 'Medtag stykliste (parts_bom.csv til Excel)' : 'Include parts_bom.csv (Excel UTF-8)'}</span>
                      </label>
                      <label className="split-inline-check">
                        <input
                          type="checkbox"
                          checked={profile.includeManifestJson}
                          onChange={(e) => updateProfile({ includeManifestJson: e.target.checked })}
                        />
                        <span>{da ? 'Medtag parts_manifest.json' : 'Include parts_manifest.json'}</span>
                      </label>
                    </div>
                    {profile.includeBomCsv && (
                      <div className="split-form-grid" style={{ marginTop: 6 }}>
                        <label>
                          <span>{da ? 'CSV-separator (Excel)' : 'CSV Delimiter (Excel)'}</span>
                          <select
                            value={profile.csvDelimiter ?? ';'}
                            onChange={(e) => updateProfile({ csvDelimiter: e.target.value as ',' | ';' })}
                          >
                            <option value=";">{da ? 'Semikolon ( ; ) — Dansk / Europæisk Excel' : 'Semicolon ( ; ) — DK / DE / EU Excel'}</option>
                            <option value=",">{da ? 'Komma ( , ) — International / US Excel' : 'Comma ( , ) — US / International Excel'}</option>
                          </select>
                        </label>
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Global DWG metadata safeguard visible on ALL tabs right above the shared export footer */}
        {dwgFooterAlert !== 'none' && (
          <div className="split-confirm-bar" role="alert" data-testid="split-dwg-dataloss-bar">
            <span>
              {dwgFooterAlert === 'loss-risk'
                ? da
                  ? 'Advarsel: Binær .dwg gemmer ikke egenskabsfelter indeni filen, og BOM CSV / Manifest JSON er slået fra — valgt "flyt til egenskabsfelt" mister tekstmetadata ved eksport.'
                  : 'Warning: Legacy binary .dwg cannot embed custom property fields and BOM CSV / Manifest JSON are off — parts using "move to property" will lose extracted text metadata on export.'
                : da
                  ? 'Bemærk: Binær .dwg gemmer ikke brugerdefinerede egenskabsfelter indeni filen, og BOM CSV / Manifest JSON er slået fra — egenskabsfelter udelades i eksporten.'
                  : 'Note: Legacy binary .dwg does not embed custom property fields and BOM CSV / Manifest JSON are off — custom properties will be omitted from export.'}
            </span>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <button type="button" className="mini-btn" onClick={() => updateProfile({ includeBomCsv: true })}>
                {da ? 'Aktivér BOM CSV' : 'Enable BOM CSV'}
              </button>
              <button type="button" className="btn-primary" onClick={() => updateProfile({ exportFormat: 'dxf' })}>
                {da ? 'Skift til DXF' : 'Switch to DXF'}
              </button>
            </div>
          </div>
        )}

        {/* Footer — Zero Dead-End Modal compliant */}
        <div className="modal-footer split-footer">
          <div className="split-footer-summary">
            <strong>
              {enabledParts.length}/{analysis.parts.length}{' '}
              {analysis.parts.length === 1 ? (da ? 'emne valgt' : 'part selected') : (da ? 'emner valgt' : 'parts selected')}
            </strong>
            <span>·</span>
            <span>{profile.exportFormat.toUpperCase()}</span>
            <span>·</span>
            <span>
              {profile.textAction === 'move-to-property'
                ? `${da ? 'Tekst → ' : 'Text → '}${profile.freeFieldName || 'PartInfo'}`
                : profile.textAction === 'delete-only'
                  ? da ? 'Slet tekst' : 'Delete text'
                  : profile.textAction === 'move-to-layer'
                    ? `${da ? 'Lag: ' : 'Layer: '}${profile.targetTextLayer}`
                    : da ? 'Behold tekst' : 'Keep text'}
            </span>
          </div>

          <div className="split-footer-buttons">
            <button type="button" className="btn-secondary" onClick={requestClose}>
              {da ? 'Luk' : 'Close'}
            </button>

            {analysis.parts.length === 0 ? (
              <>
                {activeSourceId === 'active-selection' && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => switchSource('active-all')}
                  >
                    {da ? 'Analysér hele tegningen' : 'Analyze Whole Drawing'}
                  </button>
                )}
                <button
                  type="button"
                  className="btn-primary"
                  data-testid="split-load-files-cta"
                  onClick={() => fileInputRef.current?.click()}
                >
                  {da ? 'Indlæs CAD-fil(er)…' : 'Load CAD File(s)…'}
                </button>
              </>
            ) : (
              <>
                {!activeExtDoc && (
                  <button
                    type="button"
                    className="btn-secondary"
                    data-testid="split-clean-active-btn"
                    disabled={
                      enabledParts.length === 0 ||
                      cleanupPreview.blockedByPropertyLimit ||
                      cleanupPreview.affectedTextCount === 0
                    }
                    onClick={() => setConfirmCleanPending(true)}
                    title={
                      cleanupPreview.blockedByPropertyLimit
                        ? cleanupPreview.propertyLimitReason === 'length'
                          ? da
                            ? 'Blokeret: En brugerdefineret egenskab overskrider længdegrænsen (256 tegn pr. nøgle / 16 KB pr. værdi).'
                            : 'Blocked: A custom property exceeds the length limit (256-char key / 16 KB value).'
                          : da
                            ? 'Blokeret: Tegningen vil overskride grænsen på 256 brugerdefinerede egenskaber.'
                            : 'Blocked: Drawing would exceed the 256 custom property limit.'
                        : da
                          ? 'Fjern eller flyt matchede tekster direkte i den aktive tegning (bevarer eksportmetadata)'
                          : 'Delete or move matched texts directly in the active drawing (preserves export metadata)'
                    }
                  >
                    {da ? `Rens aktiv tegning (${cleanupPreview.affectedTextCount})` : `Clean Active Drawing (${cleanupPreview.affectedTextCount})`}
                  </button>
                )}
                <button
                  type="button"
                  className="btn-secondary"
                  data-testid="split-open-tabs-btn"
                  disabled={enabledParts.length === 0}
                  onClick={handleOpenInTabs}
                  title={
                    enabledParts.length > 20
                      ? da
                        ? `Åbner de første 20 faner (brug Eksportér ZIP for alle ${enabledParts.length})`
                        : `Opens first 20 tabs (use Export ZIP for all ${enabledParts.length})`
                      : undefined
                  }
                >
                  {da
                    ? `Åbn i faner (${Math.min(20, enabledParts.length)}${enabledParts.length > 20 ? '/20 maks' : ''})`
                    : `Open in Tabs (${Math.min(20, enabledParts.length)}${enabledParts.length > 20 ? ' max' : ''})`}
                </button>
                {canPickFolder && (
                  <button
                    type="button"
                    className="btn-secondary"
                    data-testid="split-save-folder-btn"
                    disabled={enabledParts.length === 0}
                    onClick={() => void handleSaveToFolder()}
                  >
                    {da ? 'Gem i mappe…' : 'Save to Folder…'}
                  </button>
                )}
                <button
                  type="button"
                  className="btn-primary"
                  data-testid="split-export-zip-btn"
                  disabled={enabledParts.length === 0}
                  onClick={handleExportZip}
                >
                  {da ? `Eksportér ZIP (${enabledParts.length})` : `Export ZIP (${enabledParts.length})`}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
