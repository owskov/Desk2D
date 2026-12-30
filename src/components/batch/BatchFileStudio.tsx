/**
 * BatchFileStudio — Desk2D's one shared batch-file UI (list · free-text note · before/after ·
 * per-file overrides · Save + report). An *operation* (laser cleanup, engrave filename, …) only
 * supplies columns, a preview renderer, optional rule toggles and a `buildOutput` function.
 *
 * API documentation: `src/components/batch/README.md`. Pure model: `src/libs/batch/batchModel.ts`.
 */
import { useStudioWindow } from '../StudioWindow';
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ContextFeedbackButton } from '../ContextFeedback';
import {
  BATCH_SAVE_TEXT,
  batchText,
  folderSavedText,
  inPlaceText,
  nothingToSaveBlockedText,
  overwritePromptText,
  saveClosedText,
  saveFailedText,
  saveStoppedText,
  skippedBeforeSaveText,
  unsavedCloseText,
  writeFilesTitle,
  zipSavedText,
  type BatchItemVerb,
} from './batchStudioText';
import type { AppLanguage } from '@core/index';
import { createZipArchive } from '@export/index';
import {
  appendBatchSources,
  baseBatchReportRow,
  batchItemMatchesFilter,
  buildBatchCsv,
  batchItemOutputName,
  buildBatchOutputFileName,
  collectUnsaveableIncludedItems,
  formatBatchBytes,
  nextBatchIndex,
  isBatchItemSaveable,
  sortBatchItems,
  summarizeBatch,
  batchReportSummary,
  countUnsavedOutput,
  hasUnsavedOutput,
  requeueBatchItem,
  uniquifyBatchFileNames,
  type BatchItem,
  type BatchOutputNaming,
  type BatchSortValue,
  type BatchSource,
  type BatchStatusFilter,
} from '../../libs/batch/batchModel';
import { useUiI18n } from '../UiLanguageContext';
import { trFmt, trUi, type AppLanguage as StudioLanguage } from '@core/i18n';
import { historyCount, historyLine, historyPart, renderHistoryText, writtenHistoryLine, type HistoryText } from '@core/historyMessage';
import { noteFileWrite } from '@core/savedDrawing';

export interface BatchColumn<R> {
  id: string;
  header: string;
  title?: string;
  align?: 'left' | 'right' | 'center';
  width?: number | string;
  /** Value used for sorting (and for rendering when `render` is absent). */
  value: (item: BatchItem<R>) => BatchSortValue;
  render?: (item: BatchItem<R>) => React.ReactNode;
  /** Default true. `false` = plain header (e.g. a thumbnail column). */
  sortable?: boolean;
  /**
   * Makes the cell an inline text input. It shows `item.fields[id]` when the user typed something,
   * otherwise `value(item)` (e.g. the template result). Typing stores `fields[id]` and re-processes the
   * item; the ↺ button clears the per-file value again. ↑/↓ move between rows like the note column.
   */
  editable?: {
    placeholder?: string; ariaLabel?: string; maxLength?: number;
    readOnly?: (item: BatchItem<R>) => boolean;
    paste?: (item: BatchItem<R>, text: string) => Record<string, string | undefined> | undefined;
  };
}

/** Callbacks handed to `renderPreview` / `renderDetails` so an operation can edit one item (e.g. drag to place). */
export interface BatchItemApi {
  /**
   * Merge per-file fields (`undefined` deletes a key) and re-process the item. `opts.quiet`: a refresh that is
   * not a user edit (e.g. the open drawing changed) — the row is re-processed but the studio is not marked as
   * having unsaved edits.
   */
  setFields: (patch: Record<string, string | undefined>, opts?: { quiet?: boolean }) => void;
  /** Number of rows currently in the studio. */
  itemCount: number;
  /**
   * Zoom & pan the synchronized preview (requires `previewZoomPan`) so a region fills about a quarter of the frame.
   * Region in fractions of `getPreviewSize`: centre offset from the artwork centre (`cx` right, `cy` up) and size.
   */
  focusPreview?: (region: { cx: number; cy: number; w: number; h: number }) => void;
  /** Reset the synchronized preview to 100 % (requires `previewZoomPan`). */
  resetPreview?: () => void;
  /**
   * Run the operation's `applyToDrawing` for this item, exactly like its footer button (same checks, one Undo
   * step, the studio closes when nothing else is open). Only set for the selected item of an operation with
   * `applyToDrawing`.
   */
  apply?: () => void;
  /** Whether `apply` would do something right now (the footer button's enabled state). */
  canApply?: boolean;
  /** This item's result is in the drawing now (applied and not undone). */
  applied?: boolean;
}

export interface BatchRuleToggle<R> {
  id: string;
  label: string;
  description?: string;
  /** Whether the rule is on in the current global profile. */
  defaultOn: boolean;
  visibleFor?: (item: BatchItem<R>) => boolean;
}

export interface BatchProcessResult<R> {
  result?: R;
  warnings?: string[];
  error?: string;
}

/** Progress of the item being processed, shown under "Processing…" (both parts optional). */
export interface BatchProgress {
  /** 0 … 1 for the progress bar. */
  fraction?: number;
  /** Short localized status, e.g. "Step 8 of 12 · Stencil bridges". */
  text?: string;
}

export interface BatchProcessContext {
  /**
   * Aborted when the result is no longer wanted: the user pressed Stop, the settings or the item changed, the item
   * was removed or the studio closed. A process that honours it should stop and reject (the outcome is discarded).
   */
  signal: AbortSignal;
  reportProgress: (p: BatchProgress) => void;
}

export interface BatchSaveFile {
  fileName: string;
  bytes: Uint8Array;
  mimeType?: string;
}

/** Live synchronized viewport handed to `renderPreview` when `operation.previewZoomPan` is enabled. */
export interface BatchPreviewViewport {
  /** Zoom factor: 1 = fit whole artwork, up to 50 (5000%). */
  zoom: number;
  /** Pan offset from artwork center in fractions of base artwork width/height (0,0 = centered). */
  panX: number;
  panY: number;
  /** Current preview canvas pixel aspect ratio (width / height) so zoomed viewBox fills the full frame. */
  aspect: number;
  /** True when the user toggled Full-Browser Preview mode. */
  expanded: boolean;
}

export interface BatchOperation<R> {
  /** Short id, used in report/zip names (e.g. `laser-clean`). */
  id: string;
  title: string;
  subtitle?: string;
  /** Optional extra line in the empty list (e.g. where the files usually come from). */
  emptyHint?: React.ReactNode;
  /** Optional short line next to Save that says what Save does (laser-heal-ux-01). */
  saveHint?: string;
  /** `<input accept>` list, e.g. `.dxf,.dwg`. */
  accept: string;
  acceptLabel: string;
  /** Output extension incl. dot (`.dxf`). */
  outputExt: string;
  /** Default file-name suffix (`_laser`). */
  defaultSuffix: string;
  /** Use browser downloads for operations whose output must never replace a source file. */
  downloadOnly?: boolean;
  /** Download a single file directly without a report. 'default' also leaves the report unchecked for one file. */
  directSingleFileDownload?: boolean | 'default';
  /** Refresh the drawing row when its scope changes, keeping files, notes and overrides. */
  drawingSource?: Extract<BatchSource, { kind: 'custom' }>;
  /** When true, omit the persistent "Added N file." info banner when all files were added cleanly (keeps vertical space free). */
  quietAddSuccess?: boolean;
  /** When true, enable interactive synchronized zoom/pan & almost-full-browser Before/After + Slider preview. */
  previewZoomPan?: boolean;
  /** When true, plain left-click/drag in the preview belongs to the operation (e.g. click-to-place); middle-drag or Shift+drag pans when zoomed. */
  previewLeftClickPlaces?: boolean;
  /** Base world width/height of the item's preview bbox (for 1:1 cursor-anchored zoom & pan). */
  getPreviewSize?: (item: BatchItem<R>) => { width: number; height: number } | null;
  /** Changing this key resets preview zoom/pan (e.g. switching Fit full / Fit cut). */
  previewResetKey?: string;
  /**
   * Optional: Esc is offered to the operation first (after open prompts) so it can clear its own transient state
   * (e.g. a highlighted spot) before Esc leaves full-screen or closes the studio. Return true when consumed.
   */
  onEscape?: () => boolean;
  /** Optional rules the user may force on/off per file (exceptions). */
  rules?: readonly BatchRuleToggle<R>[];
  /** Any change re-processes every item (e.g. a JSON of the active profile). */
  configKey: string;
  /**
   * Optional: settings that only change the WRITTEN output (layer name, colour…), not the result.
   * A change does not re-process anything, but earlier saves count as outdated ("✓ saved" cleared,
   * the batch is unsaved again) and a Save in progress / an open overwrite question is cancelled.
   */
  outputKey?: string;
  process: (item: BatchItem<R>, ctx: BatchProcessContext) => Promise<BatchProcessResult<R>>;
  /** Show a Stop button while an item is processing (only for a `process` that honours `ctx.signal`). */
  stoppable?: boolean;
  columns: readonly BatchColumn<R>[];
  renderPreview: (
    item: BatchItem<R>,
    side: 'before' | 'after',
    api: BatchItemApi,
    viewport?: BatchPreviewViewport,
  ) => React.ReactNode;
  /** Extra per-item details under the preview (e.g. removed objects per category). */
  renderDetails?: (item: BatchItem<R>, api: BatchItemApi) => React.ReactNode;
  /**
   * Optional panel under the file list for the selected item (e.g. an action plan with its own Apply button).
   * Called with `null` when no file is selected.
   */
  renderSidePanel?: (item: BatchItem<R> | null, api: BatchItemApi | null) => React.ReactNode;
  /** Optional batch-wide inspection controls above the file list. */
  renderListTools?: (items: readonly BatchItem<R>[], selected: BatchItem<R> | null, ctx: { addSources: (sources: BatchSource[]) => void }) => React.ReactNode;
  /**
   * Replaces the general "No files yet" text of the empty list (laser-heal-ux-01: what to do first, and a
   * suggestion for the open drawing). The add buttons stay below it.
   */
  emptyContent?: (ctx: { addSources: (sources: BatchSource[]) => void }) => React.ReactNode;
  /** Visually highlight related rows without selecting them or changing filters. */
  isRowHighlighted?: (item: BatchItem<R>) => boolean;
  /**
   * Output bytes for one processed item. `fileName` is ignored — the studio names the file from
   * the original name + the user's naming choice. Returning `null` marks the item "not saved".
   */
  buildOutput: (item: BatchItem<R>) => BatchSaveFile | null | Promise<BatchSaveFile | null>;
  /** Optional: whether a processed item produces an output (e.g. false when nothing is left to cut). */
  canSave?: (item: BatchItem<R>) => boolean;
  /**
   * Optional: return a short reason when a processed item must NOT be saved (e.g. "text does not fit").
   * Blocked items are left out of the Save count, marked ⛔ in the Save column and named after Save.
   */
  saveBlocker?: (item: BatchItem<R>) => string | null;
  /**
   * `false` keeps `custom` sources (e.g. the open drawing) out of batch Save — they are changed in place
   * with `applyToDrawing` instead and get a "use Apply" hint. Default `true`.
   */
  saveCustomSources?: boolean;
  /** Re-run `process` (debounced) when the free-text note changes — for notes that feed the output. */
  reprocessOnNoteChange?: boolean;
  /** Called when items leave the list (removed) so the operation can drop per-item caches. */
  onRemoveItems?: (ids: readonly string[]) => void;
  /** What the studio does to a file, used in "3 cleaned files are not saved yet" and the Save tooltip. Default "processed". */
  itemVerb?: BatchItemVerb;
  reportFields?: (item: BatchItem<R>) => Record<string, string | number>;
  /** Extra metadata in the JSON report (profile, output settings…). */
  reportMeta?: (items: readonly BatchItem<R>[]) => Record<string, unknown>;
  /** Extra structured per-file data for JSON, separate from the flat CSV columns. */
  reportItemMeta?: (item: BatchItem<R>) => Record<string, unknown>;
  archiveName?: (names: string[]) => string;
  compactSettings?: boolean;
  reportBase?: string;
  /** A warning shown in full inside the details need not appear a second time below them. */
  warningInDetails?: (item: BatchItem<R>, warning: string) => boolean;
  /** Operation settings (profile picker, output options) shown in a collapsible panel. */
  settingsPanel?: React.ReactNode;
  /**
   * Optional in-drawing action for `custom` sources (e.g. "Apply to drawing" with Undo). `apply`
   * must NOT close the studio: the studio closes itself afterwards when no other batch work is
   * open, otherwise it stays open (nothing unsaved is ever discarded by Apply).
   */
  applyToDrawing?: {
    label: string;
    canApply: (item: BatchItem<R>) => boolean;
    /**
     * `ctx.itemCount` = rows in the studio. Return `false` when nothing was applied (e.g. a live re-check
     * failed), or a localized explanation to also show in the studio. Both leave the row available.
     */
    apply: (item: BatchItem<R>, ctx: { itemCount: number }) => void | boolean | string;
    /** Default true: Apply is one-shot per result. `false` for operations whose row re-checks the live drawing. */
    oneShot?: boolean;
    /** Default false: when true, Apply is also available for uploaded file rows (e.g. importing cleaned .ai directly into the active drawing). */
    allowUploadedFiles?: boolean;
    /**
     * Default true. `false`: no footer button — the operation offers Apply itself (via `BatchItemApi.apply`,
     * e.g. in its side panel), so the studio shows one commit button, not two with the same effect.
     */
    footerButton?: boolean;
    /**
     * Default false: Apply on the only file closes the studio. `true`: it steps aside like with several files, so
     * the user can look at the result and go back to the studio (laser-heal-ux-01).
     */
    stayAfterApply?: boolean;
    /** Text of the bar shown while the studio steps aside after Apply (default: a general text). */
    appliedHint?: string;
  };
}

export interface BatchFileStudioProps<R> {
  sourceNotice?: string;
  operation: BatchOperation<R>;
  initialSources?: readonly BatchSource[];
  /** UI language for the studio's own texts (default: the app's UI language). */
  uiLang?: AppLanguage;
  onClose: () => void;
  onDownload: (blob: Blob, fileName: string) => void;
  onLog?: (msg: string) => void;
  /**
   * Park the studio without unmounting it (e.g. while the user places something on the canvas): it is not
   * shown, keeps all rows/edits and ignores Esc until shown again.
   */
  hidden?: boolean;
  /**
   * Fired when the studio steps aside after Apply (other files still open) and when it comes back. The parent
   * should then release its modal lock so the user can look at, select and Undo the result on the canvas.
   */
  onPeekChange?: (peeking: boolean) => void;
  /** Parent's view of the peek: when it turns false (e.g. the tool was started again), the studio comes back. */
  peeking?: boolean;
  /**
   * Undo / Redo in the drawing while the studio is open (Ctrl+Z / Ctrl+Y outside text fields), so "Ctrl+Z undoes it"
   * is true inside the studio too (UX test R4).
   */
  onUndo?: () => void;
  onRedo?: () => void;
  /**
   * Identity of the drawing's content (e.g. `doc.entities`). Undo restores the exact pre-Apply value, so a row whose
   * Apply was undone becomes applicable again; Redo restores the post-Apply value and marks it applied again.
   */
  drawingToken?: unknown;
  /**
   * A message from the parent shown as a banner inside the studio (a new `id` shows it again). `resetApplied`: the
   * drawing that held the applied results is gone, so no row counts as applied any more.
   */
  notice?: { id: number; text: string; resetApplied?: boolean } | null;
  /** Optional callback fired whenever the active/selected row changes (e.g. for live rule previews). */
  onSelectionChange?: (item: BatchItem<R> | null) => void;
}

/** Frozen content of one Save (see `buildSnapshot`). */
interface SaveSnapshotState {
  files: BatchSaveFile[];
  itemIds: string[];
  failed: string[];
  /** Processed rows the operation's `saveBlocker` left out, with the reason (named in the banner). */
  blocked: string[];
  reports: { csv: string; json: string } | null;
  /** Edit revision + operation keys the snapshot was built from (a confirmation checks they still hold). */
  rev: number;
  configKey: string;
  outputKey: string;
  /** Naming / report / target choice the snapshot was built with. */
  deps: string;
  /** Note revision the report (if any) was built from. */
  noteRev: number;
}

interface BrowserFileHandle {
  createWritable(): Promise<{ write(data: Blob | Uint8Array | string): Promise<void>; close(): Promise<void> }>;
}
interface BrowserDirHandle {
  name?: string;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<BrowserFileHandle>;
  removeEntry?(name: string): Promise<void>;
}

type SaveTarget = 'zip' | 'folder';
type ViewMode = 'side' | 'slider';

const STATUS_LABEL_EN: Record<string, string> = {
  queued: 'Queued',
  processing: 'Working…',
  ready: 'OK',
  warning: 'Check',
  error: 'Error',
};

const STATUS_LABEL_DA: Record<string, string> = {
  queued: 'I kø',
  processing: 'Arbejder…',
  ready: 'OK',
  warning: 'Tjek',
  error: 'Fejl',
};

/** Status pill text: Danish keeps its own table, every other language takes the batch:: catalog keys. */
function statusLabels(lang: StudioLanguage | undefined): Record<string, string> {
  if (lang === 'da') return STATUS_LABEL_DA;
  if (!lang || lang === 'en') return STATUS_LABEL_EN;
  return Object.fromEntries(Object.entries(STATUS_LABEL_EN).map(([k, v]) => [k, trUi(v, lang, 'batch')]));
}

/** Recursively read dropped directories (Chromium/Edge/Firefox `webkitGetAsEntry`). */
async function collectDroppedSources(dt: DataTransfer): Promise<BatchSource[]> {
  type Entry = {
    isFile: boolean;
    isDirectory: boolean;
    name: string;
    fullPath: string;
    file?: (cb: (f: File) => void, err?: (e: unknown) => void) => void;
    createReader?: () => { readEntries: (cb: (es: Entry[]) => void, err?: (e: unknown) => void) => void };
  };
  const out: BatchSource[] = [];
  const entries: Entry[] = [];
  const plainFiles: File[] = [];
  for (let i = 0; i < dt.items.length; i++) {
    const it = dt.items[i];
    if (it.kind !== 'file') continue;
    const getEntry = (it as unknown as { webkitGetAsEntry?: () => Entry | null }).webkitGetAsEntry;
    const entry = getEntry ? getEntry.call(it) : null;
    if (entry) entries.push(entry);
    else {
      const f = it.getAsFile();
      if (f) plainFiles.push(f);
    }
  }
  if (entries.length === 0 && plainFiles.length === 0) {
    for (const f of Array.from(dt.files)) plainFiles.push(f);
  }
  const walk = async (entry: Entry): Promise<void> => {
    if (entry.isFile && entry.file) {
      const f = await new Promise<File | null>((res) => entry.file!((ff) => res(ff), () => res(null)));
      if (f) out.push({ kind: 'file', file: f, relPath: entry.fullPath.replace(/^\//, '') });
      return;
    }
    if (entry.isDirectory && entry.createReader) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise<Entry[]>((res) => reader.readEntries((es) => res(es), () => res([])));
        if (batch.length === 0) break;
        for (const child of batch) await walk(child);
      }
    }
  };
  for (const e of entries) await walk(e);
  for (const f of plainFiles) out.push({ kind: 'file', file: f });
  return out;
}

function supportsDirectoryPicker(): boolean {
  return typeof window !== 'undefined' && typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

function effectiveCanSave<R>(op: BatchOperation<R>): (item: BatchItem<R>) => boolean {
  return (it) =>
    !(op.saveCustomSources === false && it.source.kind === 'custom') && !op.saveBlocker?.(it) && (op.canSave ? op.canSave(it) : true);
}

export function BatchFileStudio<R>(props: BatchFileStudioProps<R>): React.ReactElement {
  const { tr: __tr, lang: contextLang } = useUiI18n();
  // UT R3: the studios do not all pass uiLang; the app's UI language is the fallback, not English.
  const uiLang: StudioLanguage = props.uiLang ?? contextLang;
  /** A warning or error the operation wrote with historyLine, in the UI language. */
  const shown = (text: string) => writtenHistoryLine(text, uiLang) ?? text;
  const { operation, onClose, onDownload, onLog } = props;
  const operationRef = useRef(operation);
  operationRef.current = operation;
  // Studios that do not pass uiLang (Engrave) still follow the UI language.
  const studio = useStudioWindow(operation.id);
  const lang = props.uiLang ?? contextLang;
  const titleId = useId();
  const STATUS_LABEL = statusLabels(lang);
  // "1 file" / "3 files" in the UI language (batch:: keys, one wording for 1 and one for more).
  const countFiles = (n: number) => trFmt(n === 1 ? '1 file' : '{count} files', { count: n }, lang, 'batch');
  const countErrors = (n: number) => trFmt(n === 1 ? '1 error' : '{count} errors', { count: n }, lang, 'batch');
  const [items, setItems] = useState<BatchItem<R>[]>(() =>
    props.initialSources && props.initialSources.length > 0
      ? appendBatchSources<R>([], props.initialSources).items
      : [],
  );
  const [selectedId, setSelectedId] = useState<string | null>(() => null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<BatchStatusFilter>('all');
  const [sortKey, setSortKey] = useState<string>('#');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [viewMode, setViewMode] = useState<ViewMode>('side');
  const [sliderPct, setSliderPct] = useState(50);
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const [pvZoom, setPvZoom] = useState(1);
  const [pvPan, setPvPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [pvAspect, setPvAspect] = useState(1.6);
  const [pvPanning, setPvPanning] = useState(false);
  const [sliderDragging, setSliderDragging] = useState(false);
  const [saveTarget, setSaveTarget] = useState<SaveTarget>('zip');
  const [naming, setNaming] = useState<BatchOutputNaming>({ mode: 'suffix', suffix: operation.defaultSuffix, ext: operation.outputExt });
  useEffect(() => {
    setNaming((prev) => (prev.ext === operation.outputExt ? prev : { ...prev, ext: operation.outputExt }));
  }, [operation.outputExt]);
  const canSave = useMemo(() => effectiveCanSave(operation), [operation]);
  const summary = useMemo(() => summarizeBatch(items, canSave), [items, canSave]);
  const [reportChoice, setIncludeReport] = useState<boolean>();
  const includeReport = reportChoice ?? (operation.directSingleFileDownload !== 'default' || summary.saveable > 1);
  const includeReportRef = useRef(includeReport);
  includeReportRef.current = includeReport;
  const [banner, setBanner] = useState<{ kind: 'info' | 'ok' | 'warn' | 'error'; text: string; saveReceipt?: boolean } | null>(null);
  const clearLaserSaveReceipt = () => {
    if (operation.id === 'laser-clean') setBanner((current) => current?.saveReceipt ? null : current);
  };
  // Parent notices (e.g. "the drawing this studio was opened on was closed") belong where the user is looking:
  // inside the studio, not behind it on the canvas (council R3).
  const noticeId = props.notice?.id;
  useEffect(() => {
    if (noticeId !== undefined && props.notice) {
      setBanner({ kind: 'warn', text: props.notice.text });
      if (props.notice.resetApplied) {
        // laser-heal-ux-01: the result went away with its drawing tab — the row may be applied again.
        applyTokensRef.current.clear();
        appliedRevBackup.current.clear();
        lastAppliedRef.current = null;
        setApplied(new Map());
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [noticeId]);
  /**
   * After Apply with other files still in the batch, the studio steps aside so the applied result is
   * visible on the canvas (AGENTS.md §7.3); a small bar brings the batch back (user test R1).
   */
  const [peek, setPeek] = useState(false);
  const hidden = Boolean(props.hidden) || peek;
  const [confirmClose, setConfirmClose] = useState(false);
  const [overwritePrompt, setOverwritePrompt] = useState<{
    dir: BrowserDirHandle;
    snap: SaveSnapshotState;
    existing: string[];
  } | null>(null);
  const [notesPending, setNotesPending] = useState(0);
  const [saving, setSaving] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [showSettings, setShowSettings] = useState(() =>
    !operation.compactSettings || typeof window === 'undefined' || window.innerHeight > 780,
  );
  const [lastSaveRev, setLastSaveRev] = useState(0);
  const [editRev, setEditRev] = useState(0);
  /** Notes live only in the report: their own revision, "saved" only when a report was written/downloaded. */
  const [noteRev, setNoteRev] = useState(0);
  const [notesSavedRev, setNotesSavedRev] = useState(0);
  const noteRevRef = useRef(0);
  /** Bumped on every explicit pick — clicking the already selected row counts as a new look. */
  const [pickSeq, setPickSeq] = useState(0);
  /** Items whose result was applied to the drawing (id → item revision): Apply is one-shot per result. */
  const [applied, setApplied] = useState<ReadonlyMap<string, number>>(() => new Map());
  /** Apply clicked while the selected file was being re-processed: apply its fresh result when ready. */
  const [pendingApplyId, setPendingApplyId] = useState<string | null>(null);
  /** Latest Undo / Redo callbacks (the key listener is long-lived; the parent's callbacks change with the drawing). */
  const undoRedoRef = useRef<{ undo?: () => void; redo?: () => void }>({});
  undoRedoRef.current = { undo: props.onUndo, redo: props.onRedo };
  /** Drawing content right before / after each row's Apply (see `drawingToken`). */
  const applyTokensRef = useRef(new Map<string, { before: unknown; after: unknown }>());
  /** The row applied last (the peek bar talks about that Apply only — council R1). */
  const lastAppliedRef = useRef<string | null>(null);
  const appliedRevBackup = useRef(new Map<string, number>());
  useEffect(() => {
    const tok = props.drawingToken;
    if (tok === undefined) return;
    for (const [id, rec] of applyTokensRef.current) {
      if (rec.after === undefined && tok !== rec.before) rec.after = tok;
      if (tok === rec.before && applied.has(id)) {
        // Undone in the drawing: this result may be applied again.
        appliedRevBackup.current.set(id, applied.get(id) ?? 0);
        setApplied((m) => {
          const n = new Map(m);
          n.delete(id);
          return n;
        });
        setBanner({ kind: 'info', text: __tr("Undone in the drawing — you can apply the result again.") });
      } else if (rec.after !== undefined && tok === rec.after && !applied.has(id)) {
        // Redone: it is in the drawing again — and the "Undone" banner no longer applies.
        // Read the refs now, not inside the updater (React runs it later).
        const rev = appliedRevBackup.current.get(id) ?? revRef.current.get(id) ?? 0;
        setApplied((m) => new Map(m).set(id, rev));
        setBanner({ kind: 'ok', text: __tr("Redone — the result is in the drawing again (Ctrl+Z undoes it).") });
      }
    }
  }, [props.drawingToken]); // eslint-disable-line react-hooks/exhaustive-deps -- react to drawing changes only

  const cardRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const beforeCanvasRef = useRef<HTMLDivElement>(null);
  const afterCanvasRef = useRef<HTMLDivElement>(null);
  const sliderCanvasRef = useRef<HTMLDivElement>(null);
  const panDragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    startPanX: number;
    startPanY: number;
    elemW: number;
    elemH: number;
  } | null>(null);
  const sliderDragPointerRef = useRef<number | null>(null);
  useEffect(() => {
    if (previewRef.current) previewRef.current.scrollTop = 0;
  }, [selectedId, viewMode, previewExpanded]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const busyRef = useRef(false);
  const revRef = useRef(new Map<string, number>());
  const dragDepth = useRef(0);
  const opRef = useRef(operation);
  opRef.current = operation;
  // Processing order: the row the user is looking at goes first.
  const selectedIdRef = useRef<string | null>(null);
  selectedIdRef.current = selectedId;
  /** Row the user picked explicitly (click, keys, Prev/Next) — only those count as "reviewed". */
  const userPickRef = useRef<string | null>(null);
  const noteTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const editRevRef = useRef(editRev);
  editRevRef.current = editRev;
  noteRevRef.current = noteRev;
  const savingRef = useRef(false);
  /** Set when the studio unmounts: a save still running stops before its next write. */
  const closedRef = useRef(false);
  useEffect(() => {
    closedRef.current = false; // (StrictMode re-mount)
    return () => {
      closedRef.current = true;
    };
  }, []);
  /** Everything a Save depends on besides the items — compared before anything is written. */
  const saveDepsRef = useRef('');
  saveDepsRef.current = JSON.stringify([naming, includeReport, saveTarget]);

  const rules = operation.rules ?? [];

  // ---- processing queue (one item at a time, yields to the UI between items) ----
  /** The run in flight: its item, abort controller, and whether the user stopped it. */
  const runRef = useRef<{ id: string; ctrl: AbortController; stoppedByUser: boolean } | null>(null);
  const [runProgress, setRunProgress] = useState<(BatchProgress & { id: string }) | null>(null);
  /** The running item's result is no longer wanted (settings/item changed, removed, studio closed): stop it. */
  const abortRun = (id: string) => {
    const run = runRef.current;
    if (run && run.id === id && !run.ctrl.signal.aborted) run.ctrl.abort();
  };
  const bumpRev = (id: string) => {
    revRef.current.set(id, (revRef.current.get(id) ?? 0) + 1);
    abortRun(id);
  };
  const stopRun = () => {
    const run = runRef.current;
    if (!run || run.ctrl.signal.aborted) return;
    run.stoppedByUser = true;
    run.ctrl.abort();
  };
  useEffect(
    () => () => {
      runRef.current?.ctrl.abort();
    },
    [],
  );
  /** configKey each item's current result was computed with (Apply must never use a result for older settings). */
  const resultConfigRef = useRef(new Map<string, string>());

  useEffect(() => {
    if (busyRef.current) return;
    const sel = items.find((it) => it.id === selectedIdRef.current && it.status === 'queued');
    const next = sel ?? items.find((it) => it.status === 'queued');
    if (!next) return;
    busyRef.current = true;
    const rev = revRef.current.get(next.id) ?? 0;
    setItems((prev) => prev.map((it) => (it.id === next.id ? { ...it, status: 'processing' } : it)));
    const ctrl = new AbortController();
    const current = { id: next.id, ctrl, stoppedByUser: false };
    runRef.current = current;
    setRunProgress(null);
    const run = async () => {
      await new Promise((r) => setTimeout(r, 0));
      let outcome: BatchProcessResult<R>;
      const cfg = opRef.current.configKey;
      try {
        if (ctrl.signal.aborted) throw new Error('aborted');
        outcome = await opRef.current.process(next, {
          signal: ctrl.signal,
          reportProgress: (p) => {
            if (runRef.current === current && !ctrl.signal.aborted) setRunProgress({ id: next.id, ...p });
          },
        });
      } catch (err) {
        outcome = { error: err instanceof Error ? err.message : String(err) };
      }
      if (current.stoppedByUser) outcome = { error: __tr("Stopped by you — nothing was changed.") };
      if (runRef.current === current) {
        runRef.current = null;
        setRunProgress(null);
      }
      busyRef.current = false;
      if ((revRef.current.get(next.id) ?? 0) === rev) {
        resultConfigRef.current.set(next.id, cfg);
        if (outcome.error) clearLaserSaveReceipt();
      }
      // The Map itself is stable; read it when React applies the update, as before.
      const revs = revRef.current;
      setItems((prev) =>
        prev.map((it) => {
          if (it.id !== next.id) return it;
          if ((revs.get(it.id) ?? 0) !== rev) return { ...it, status: 'queued' };
          const warnings = outcome.warnings ?? [];
          return {
            ...it,
            pendingUnsaved: undefined,
            result: outcome.result,
            warnings,
            error: outcome.error,
            status: outcome.error ? 'error' : warnings.length > 0 ? 'warning' : 'ready',
          };
        }),
      );
    };
    void run();
  }, [items]);

  // Re-process everything when the operation config (profile/output options) changes.
  const firstConfig = useRef(operation.configKey);
  // A Save pressed just as a settings field commits (it commits when it loses focus to the button): the files are
  // re-processed, Save is disabled or moves under the pointer and its click never arrives (laser-keep-felt-01).
  // The press is kept and the Save runs once the files are processed again.
  const saveIntentRef = useRef<{ at: number; armed: boolean } | null>(null);
  const savePressAtRef = useRef(-Infinity);
  useEffect(() => {
    if (firstConfig.current === operation.configKey) return;
    firstConfig.current = operation.configKey;
    clearLaserSaveReceipt();
    const intent = saveIntentRef.current;
    if (intent && !intent.armed) saveIntentRef.current = performance.now() - intent.at < 1500 ? { ...intent, armed: true } : null;
    // New results must be looked at again before they count as reviewed.
    userPickRef.current = null;
    // New rules → new result: earlier review marks no longer apply.
    const drawing = operation.drawingSource;
    setItems((prev) =>
      prev.map((it) => {
        bumpRev(it.id);
        const row = requeueBatchItem(it, editRev > lastSaveRev, canSave);
        row.reviewed = false;
        if (drawing && it.source.kind === 'custom') {
          row.source = drawing;
          row.fileName = drawing.label;
        }
        return row;
      }),
    );
    setEditRev((r) => r + 1);
  }, [operation.configKey, operation.drawingSource]);

  // Anything that changes what a Save would write cancels an open overwrite question (it must never
  // write an outdated snapshot).
  const overwriteOpenRef = useRef(false);
  overwriteOpenRef.current = overwritePrompt !== null;
  useEffect(() => {
    if (!overwriteOpenRef.current) return;
    setOverwritePrompt(null);
    setBanner({ kind: 'info', text: 'Something changed while the overwrite question was open — nothing was written. Press Save again.' });
  }, [editRev, includeReport ? noteRev : -1, naming, includeReport, saveTarget, operation.configKey, operation.outputKey]);

  // Output-only settings changed: nothing to re-process, but earlier saves are outdated.
  const firstOutputKey = useRef(operation.outputKey ?? '');
  useEffect(() => {
    const k = operation.outputKey ?? '';
    if (firstOutputKey.current === k) return;
    firstOutputKey.current = k;
    clearLaserSaveReceipt();
    setItems((prev) => (prev.some((it) => it.savedAs) ? prev.map((it) => (it.savedAs ? { ...it, savedAs: undefined } : it)) : prev));
    setEditRev((r) => r + 1);
  }, [operation.outputKey]);

  // ---- derived list ----
  const columnById = useMemo(() => {
    const m = new Map<string, BatchColumn<R>>();
    for (const c of operation.columns) m.set(c.id, c);
    return m;
  }, [operation.columns]);

  const orderIndex = useMemo(() => new Map(items.map((it, i) => [it.id, i + 1])), [items]);

  const visible = useMemo(() => {
    const filtered = items.filter(
      (it) => batchItemMatchesFilter(it, filter, search) || (filter === 'unreviewed' && it.id === selectedId && batchItemMatchesFilter(it, 'all', search)),
    );
    const getValue = (it: BatchItem<R>): BatchSortValue => {
      switch (sortKey) {
        case '#':
          return orderIndex.get(it.id) ?? 0;
        case 'file':
          return it.relPath ?? it.fileName;
        case 'status':
          return it.status;
        case 'warnings':
          return it.warnings.length + (it.error ? 100 : 0);
        case 'note':
          return it.note;
        default: {
          const col = columnById.get(sortKey);
          if (!col) return null;
          // Editable columns sort by what the row shows: the user's text, else the computed value.
          const own = col.editable ? it.fields?.[col.id] : undefined;
          return own !== undefined ? own : col.value(it);
        }
      }
    };
    return sortBatchItems(filtered, getValue, sortDir);
  }, [items, filter, search, sortKey, sortDir, columnById, orderIndex, selectedId]);

  const selected = useMemo(() => items.find((it) => it.id === selectedId) ?? null, [items, selectedId]);
  const extraWarnings = selected?.warnings.filter(w => !operation.warningInDetails?.(selected, w)) ?? [];
  const onSelectionChangeRef = useRef(props.onSelectionChange);
  onSelectionChangeRef.current = props.onSelectionChange;
  useEffect(() => {
    onSelectionChangeRef.current?.(selected);
  }, [selected]);
  const zoomPanEnabled = Boolean(operation.previewZoomPan);
  const leftClickPlaces = Boolean(operation.previewLeftClickPlaces);
  const canZoomSelected = Boolean(selected && (selected.status === 'ready' || selected.status === 'warning'));
  const selectedSize = useMemo(
    () => (zoomPanEnabled && selected ? (operation.getPreviewSize?.(selected) ?? null) : null),
    [zoomPanEnabled, selected, operation],
  );
  const pvStateRef = useRef({ zoom: 1, panX: 0, panY: 0, aspect: 1.6, baseW: 100, baseH: 100 });
  pvStateRef.current = {
    zoom: pvZoom,
    panX: pvPan.x,
    panY: pvPan.y,
    aspect: pvAspect,
    baseW: Math.max(selectedSize?.width ?? 100, 1e-6),
    baseH: Math.max(selectedSize?.height ?? 100, 1e-6),
  };

  // Reset zoom & pan cleanly when switching file or switching Fit full / Fit cut
  useEffect(() => {
    pvStateRef.current.zoom = 1;
    pvStateRef.current.panX = 0;
    pvStateRef.current.panY = 0;
    setPvZoom(1);
    setPvPan({ x: 0, y: 0 });
  }, [selectedId, operation.previewResetKey]);

  // Zero dead-end invariant: exit Full-Browser Preview automatically if no file remains selected
  useEffect(() => {
    if (!selected && previewExpanded) setPreviewExpanded(false);
  }, [selected, previewExpanded]);

  // Keep keyboard focus inside the dialog when Full-Browser mode hides/restores panes (prevents focus dropping to BODY)
  const didToggleExpandRef = useRef(false);
  useEffect(() => {
    if (!didToggleExpandRef.current) {
      didToggleExpandRef.current = true;
      return;
    }
    const rafId = requestAnimationFrame(() => {
      const active = document.activeElement as HTMLElement | null;
      const inCard = Boolean(active && cardRef.current?.contains(active));
      const hiddenPane = Boolean(active && active.offsetParent === null);
      if (!inCard || hiddenPane) {
        (previewExpanded ? cardRef.current : (listRef.current ?? cardRef.current))?.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [previewExpanded]);

  const clampPreviewPan = useCallback((px: number, py: number, z: number): { x: number; y: number } => {
    if (z <= 1.0001) return { x: 0, y: 0 };
    const lim = 0.65;
    return {
      x: Math.max(-lim, Math.min(lim, px)),
      y: Math.max(-lim, Math.min(lim, py)),
    };
  }, []);

  const getPreviewRect = useCallback((el: HTMLElement): DOMRect => {
    const svg = el.querySelector('svg');
    if (svg) {
      const sr = svg.getBoundingClientRect();
      if (sr.width > 1 && sr.height > 1) return sr;
    }
    return el.getBoundingClientRect();
  }, []);

  const zoomPreviewAt = useCallback(
    (factor: number, relX: number, relY: number, elemW?: number, elemH?: number) => {
      const st = pvStateRef.current;
      const oldZoom = st.zoom;
      const nextZoom = Math.max(1, Math.min(50, +(oldZoom * factor).toFixed(4)));
      if (nextZoom <= 1.001) {
        st.zoom = 1;
        st.panX = 0;
        st.panY = 0;
        setPvZoom(1);
        setPvPan({ x: 0, y: 0 });
        return;
      }
      const aspect = elemW && elemH && elemH > 1 ? elemW / elemH : st.aspect;
      const fitW = Math.max(st.baseW, st.baseH * aspect);
      const fitH = fitW / Math.max(aspect, 0.05);
      const viewWOld = fitW / oldZoom;
      const viewHOld = fitH / oldZoom;
      const viewWNew = fitW / nextZoom;
      const viewHNew = fitH / nextZoom;
      const nextPanX = st.panX + (relX * (viewWOld - viewWNew)) / st.baseW;
      const nextPanY = st.panY - (relY * (viewHOld - viewHNew)) / st.baseH;
      const clamped = clampPreviewPan(nextPanX, nextPanY, nextZoom);
      // Update ref synchronously so rapid multi-event wheel bursts within one animation frame compound cleanly!
      st.zoom = nextZoom;
      st.panX = clamped.x;
      st.panY = clamped.y;
      setPvZoom(nextZoom);
      setPvPan(clamped);
    },
    [clampPreviewPan],
  );

  const focusPreview = useCallback(
    (region: { cx: number; cy: number; w: number; h: number }) => {
      const st = pvStateRef.current;
      const aspect = Math.max(st.aspect, 0.05);
      const fitW = Math.max(st.baseW, st.baseH * aspect);
      const fitH = fitW / aspect;
      const regionW = Math.max(region.w * st.baseW, 1e-9);
      const regionH = Math.max(region.h * st.baseH, 1e-9);
      // Region fills ~1/4 of the frame so the surrounding artwork stays visible for orientation; a larger region
      // (e.g. a long bridge tab) is still zoomed until it fills ~3/4 of the frame (max 3×), never left at 100 %.
      const zContext = Math.min(fitW / (regionW * 4), fitH / (regionH * 4));
      const zFill = Math.min(3, fitW / (regionW * 1.6), fitH / (regionH * 1.6));
      const z = Math.max(1, Math.min(40, Math.max(zContext, zFill)));
      const nextZoom = +z.toFixed(4);
      const clamped = clampPreviewPan(region.cx, region.cy, nextZoom);
      st.zoom = nextZoom;
      st.panX = clamped.x;
      st.panY = clamped.y;
      setPvZoom(nextZoom);
      setPvPan(clamped);
      // When the user scrolled the details below the previews (small screens), bring the previews back into view.
      // The whole compare block (Before / After labels + previews) is what the user needs to see.
      const canvasEl = sliderCanvasRef.current ?? afterCanvasRef.current ?? beforeCanvasRef.current;
      const canvas = (canvasEl?.closest('.bfs-compare-side, .bfs-compare-slider') as HTMLElement | null) ?? canvasEl;
      const pane = previewRef.current;
      if (canvas && pane) {
        const cr = canvas.getBoundingClientRect();
        const pr = pane.getBoundingClientRect();
        // The sticky Prev / Next bar covers the top of the pane while scrolled (user-test R4: captions hidden under it).
        const bar = pane.querySelector<HTMLElement>('.bfs-preview-bar');
        const viewTop = Math.max(pr.top, 0) + (bar ? bar.getBoundingClientRect().height : 0);
        const viewBottom = Math.min(pr.bottom, window.innerHeight);
        // Any part of the preview cut off (the focus box may sit in that part) → scroll it fully into view.
        // Taller than the visible pane (small window / browser zoom): align its top so the zoomed centre is as visible as possible.
        if (cr.height > 0 && (cr.top < viewTop - 1 || cr.bottom > viewBottom + 1)) {
          const fits = cr.height <= viewBottom - viewTop;
          pane.scrollTop += !fits || cr.top < viewTop ? cr.top - viewTop : cr.bottom - viewBottom;
        }
      }
    },
    [clampPreviewPan],
  );

  const resetPreviewZoom = useCallback(() => {
    pvStateRef.current.zoom = 1;
    pvStateRef.current.panX = 0;
    pvStateRef.current.panY = 0;
    setPvZoom(1);
    setPvPan({ x: 0, y: 0 });
  }, []);

  // Measure live canvas aspect ratio & bind non-passive wheel zoom so scrolling zooms cleanly without scrolling the modal
  useEffect(() => {
    if (!zoomPanEnabled) return;
    const activeEl = viewMode === 'slider' ? sliderCanvasRef.current : beforeCanvasRef.current;
    const targets = (
      viewMode === 'slider'
        ? [sliderCanvasRef.current]
        : [beforeCanvasRef.current, afterCanvasRef.current]
    ).filter((el): el is HTMLDivElement => Boolean(el));
    if (targets.length === 0) return;

    const measure = () => {
      const el = activeEl ?? targets[0];
      if (!el) return;
      const r = getPreviewRect(el);
      if (r.width > 10 && r.height > 10) {
        const nextAspect = r.width / r.height;
        pvStateRef.current.aspect = nextAspect;
        setPvAspect((prev) => (Math.abs(prev - nextAspect) > 0.002 ? nextAspect : prev));
      }
    };
    measure();
    const rafId = requestAnimationFrame(measure);
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && activeEl) {
      ro = new ResizeObserver(measure);
      ro.observe(activeEl);
    }

    const onWheel = (e: WheelEvent) => {
      const el = e.currentTarget as HTMLDivElement;
      const rect = getPreviewRect(el);
      if (rect.width <= 1 || rect.height <= 1) return;
      e.preventDefault();
      e.stopPropagation();
      const rawDy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      const clampedDy = Math.max(-240, Math.min(240, rawDy));
      const factor = Math.exp(-clampedDy * 0.0022);
      const relX = (e.clientX - rect.left) / rect.width - 0.5;
      const relY = (e.clientY - rect.top) / rect.height - 0.5;
      zoomPreviewAt(factor, relX, relY, rect.width, rect.height);
    };

    for (const el of targets) el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      for (const el of targets) el.removeEventListener('wheel', onWheel);
    };
  }, [zoomPanEnabled, viewMode, previewExpanded, selected?.id, selected?.status, zoomPreviewAt, getPreviewRect]);

  const onPreviewPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (!zoomPanEnabled) return;
      if (e.button !== 0 && e.button !== 1) return;
      if (opRef.current.previewLeftClickPlaces && e.button === 0 && !e.shiftKey) return;
      if (e.button === 1) e.preventDefault();
      if (pvStateRef.current.zoom <= 1.001) return;
      const rect = getPreviewRect(e.currentTarget);
      if (rect.width <= 1 || rect.height <= 1) return;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Synthetic events in tests may not have an active pointer id
      }
      panDragRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startPanX: pvStateRef.current.panX,
        startPanY: pvStateRef.current.panY,
        elemW: rect.width,
        elemH: rect.height,
      };
      setPvPanning(true);
    },
    [zoomPanEnabled, getPreviewRect],
  );

  const onPreviewPointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const drag = panDragRef.current;
      if (!drag || drag.pointerId !== e.pointerId) return;
      const st = pvStateRef.current;
      const aspect = drag.elemW / Math.max(drag.elemH, 1);
      const fitW = Math.max(st.baseW, st.baseH * aspect);
      const fitH = fitW / Math.max(aspect, 0.05);
      const viewW = fitW / st.zoom;
      const viewH = fitH / st.zoom;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      const nextPanX = drag.startPanX - ((dx / drag.elemW) * viewW) / st.baseW;
      const nextPanY = drag.startPanY + ((dy / drag.elemH) * viewH) / st.baseH;
      const clamped = clampPreviewPan(nextPanX, nextPanY, st.zoom);
      st.panX = clamped.x;
      st.panY = clamped.y;
      setPvPan(clamped);
    },
    [clampPreviewPan],
  );

  const onPreviewPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = panDragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    panDragRef.current = null;
    setPvPanning(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  }, []);

  const onPreviewDoubleClick = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!zoomPanEnabled || opRef.current.previewLeftClickPlaces) return;
      if (pvStateRef.current.zoom > 1.01) {
        resetPreviewZoom();
        return;
      }
      const rect = getPreviewRect(e.currentTarget);
      if (rect.width <= 1 || rect.height <= 1) return;
      const relX = (e.clientX - rect.left) / rect.width - 0.5;
      const relY = (e.clientY - rect.top) / rect.height - 0.5;
      zoomPreviewAt(2.5, relX, relY, rect.width, rect.height);
    },
    [zoomPanEnabled, resetPreviewZoom, zoomPreviewAt, getPreviewRect],
  );

  const updateSliderFromClientX = useCallback(
    (clientX: number) => {
      const el = sliderCanvasRef.current;
      if (!el) return;
      const r = getPreviewRect(el);
      if (r.width <= 1) return;
      const pct = Math.max(0, Math.min(100, ((clientX - r.left) / r.width) * 100));
      setSliderPct(Math.round(pct * 10) / 10);
    },
    [getPreviewRect],
  );

  const onSliderHandlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore
      }
      sliderDragPointerRef.current = e.pointerId;
      setSliderDragging(true);
      updateSliderFromClientX(e.clientX);
    },
    [updateSliderFromClientX],
  );

  const onSliderHandlePointerMove = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (sliderDragPointerRef.current !== e.pointerId) return;
      e.stopPropagation();
      updateSliderFromClientX(e.clientX);
    },
    [updateSliderFromClientX],
  );

  const onSliderHandlePointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (sliderDragPointerRef.current !== e.pointerId) return;
    e.stopPropagation();
    sliderDragPointerRef.current = null;
    setSliderDragging(false);
    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
  }, []);

  const previewViewport = useMemo<BatchPreviewViewport | undefined>(
    () =>
      zoomPanEnabled
        ? { zoom: pvZoom, panX: pvPan.x, panY: pvPan.y, aspect: pvAspect, expanded: previewExpanded }
        : undefined,
    [zoomPanEnabled, pvZoom, pvPan.x, pvPan.y, pvAspect, previewExpanded],
  );
  const isSaveExcluded = useCallback(
    (it: BatchItem<R>) => opRef.current.saveCustomSources === false && it.source.kind === 'custom',
    [],
  );
  const unreviewedSaveable = useMemo(
    () => items.filter((it) => !it.reviewed && isBatchItemSaveable(it, canSave)).length,
    [items, canSave],
  );
  const itemVerb = operation.itemVerb ?? 'processed';
  // Notes are tracked independently of the files they describe.
  const notedCount = items.filter((it) => Boolean(it.note?.trim())).length;
  // Only files without a current save count: a file marked "✓ saved" is not unsaved work.
  const unsavedOutputCount = useMemo(() => countUnsavedOutput(items, canSave), [items, canSave]);
  const outputUnsaved = unsavedOutputCount > 0 && editRev > lastSaveRev;
  const notesUnsaved = notedCount > 0 && noteRev > notesSavedRev;
  // Unsaved work = output not saved since the last change, or notes not yet in a written report.
  const unsaved = outputUnsaved || notesUnsaved;

  // Opened on a source the user chose (e.g. the open drawing): that row is what they look at.
  useEffect(() => {
    if (props.initialSources && props.initialSources.length > 0 && itemsRef.current[0]) {
      userPickRef.current = itemsRef.current[0].id;
      setSelectedId(itemsRef.current[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Auto-select the first visible row; keep selection valid while filtering.
  useEffect(() => {
    if (visible.length === 0) return;
    if (!selectedId || !visible.some((v) => v.id === selectedId)) setSelectedId(visible[0].id);
  }, [visible, selectedId]);

  // Mark a row reviewed once the user explicitly picked it and its result is visible. Automatic
  // selection (first row, filter changes) never counts — otherwise the "Not reviewed" filter would
  // chain through every row by itself.
  useEffect(() => {
    if (!selected || selected.reviewed || userPickRef.current !== selected.id) return;
    if (selected.status !== 'ready' && selected.status !== 'warning') return;
    setItems((prev) => prev.map((it) => (it.id === selected.id ? { ...it, reviewed: true } : it)));
  }, [selected, pickSeq]);

  const pick = useCallback((id: string | null) => {
    userPickRef.current = id;
    setSelectedId(id);
    setPickSeq((n) => n + 1);
    if (id) {
      setItems((prev) => {
        const target = prev.find((it) => it.id === id);
        if (!target || target.reviewed || (target.status !== 'ready' && target.status !== 'warning')) return prev;
        return prev.map((it) => (it.id === id ? { ...it, reviewed: true } : it));
      });
    }
  }, []);

  // Keep the selected row scrolled into view.
  useEffect(() => {
    if (!selectedId) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-row-id="${selectedId}"]`);
    row?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedId]);

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const openerWasHeaderBtn = Boolean(opener?.closest?.('.cad-header, .cad-ribbon'));
    const openerWasKeyboard = Boolean(opener?.matches?.(':focus-visible'));
    cardRef.current?.focus();
    const timers = noteTimers.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      const isUsable = (el: HTMLElement | null): el is HTMLElement =>
        el !== null &&
        el !== document.body &&
        document.contains(el) &&
        el.getClientRects().length > 0 &&
        !el.matches(':disabled') &&
        !['hidden', 'collapse'].includes(window.getComputedStyle(el).visibility) &&
        !el.closest('[inert], details:not([open])');
      requestAnimationFrame(() => {
        if (document.activeElement && document.activeElement !== document.body) return;
        if (isUsable(opener) && (!openerWasHeaderBtn || openerWasKeyboard)) {
          opener.focus({ preventScroll: true });
          if (document.activeElement === opener) return;
        }
        const cli = document.querySelector<HTMLElement>('input.cli-input');
        if (isUsable(cli)) cli.focus({ preventScroll: true });
      });
    };
  }, []);

  // ---- adding files ----
  const addSources = useCallback(
    (sources: BatchSource[]) => {
      if (sources.length === 0) return;
      const res = appendBatchSources(itemsRef.current, sources, opRef.current.accept);
      const added = res.added;
      const addedIds = new Set(added.map((a) => a.id));
      // Functional update: never overwrite results that the queue wrote since the last render.
      // The first real files also take the "current drawing" row out of the batch save (it can still
      // be ticked again) so a ZIP of files never silently contains the open drawing.
      const firstFiles = added.some((a) => a.source.kind === 'file') && !itemsRef.current.some((it) => it.source.kind === 'file');
      const autoExcluded = firstFiles ? itemsRef.current.filter((it) => it.source.kind === 'custom' && it.include).length : 0;
      setItems((prev) => {
        const known = new Set(prev.map((it) => it.id));
        const base = autoExcluded > 0 ? prev.map((it) => (it.source.kind === 'custom' ? { ...it, include: false } : it)) : prev;
        return [...base, ...added.filter((a) => !known.has(a.id) && addedIds.has(a.id))];
      });
      // Only a real change makes the batch "unsaved" (a dropped .png or duplicate changes nothing).
      if (added.length > 0 || autoExcluded > 0) setEditRev((r) => r + 1);
      const parts: string[] = [];
      if (res.added.length > 0) parts.push(trFmt("Added {v0}.", { v0: countFiles(res.added.length) }, lang));
      if (autoExcluded > 0)
        parts.push(
          opRef.current.saveCustomSources === false
            ? inPlaceText('added', opRef.current.applyToDrawing?.label ?? __tr("Apply"), opRef.current.acceptLabel, lang)
            : __tr("The open drawing is not part of the batch save (tick its row to include it)."),
        );
      if (res.skippedDuplicate.length > 0)
        parts.push(trFmt("{v0} already in the list.", { v0: res.skippedDuplicate.length }, lang));
      if (res.skippedUnsupported.length > 0)
        parts.push(
          trFmt("{v0} skipped (not {v1}): {v2}{v3}.", { v0: res.skippedUnsupported.length, v1: opRef.current.acceptLabel, v2: res.skippedUnsupported.slice(0, 3).join(', '), v3: res.skippedUnsupported.length > 3 ? '…' : '' }, lang),
        );
      const isCleanQuietAdd =
        Boolean(opRef.current.quietAddSuccess) &&
        res.added.length > 0 &&
        autoExcluded === 0 &&
        res.skippedDuplicate.length === 0 &&
        res.skippedUnsupported.length === 0;
      if (isCleanQuietAdd) {
        setBanner(null);
      } else {
        setBanner({ kind: res.added.length > 0 ? 'info' : 'warn', text: parts.join(' ') || (__tr("No files added.")) });
      }
      if (res.added.length > 0) {
        if (!selectedId || firstFiles) pick(res.added[0].id);
        // Keyboard browsing works right away (↑/↓ in the list).
        requestAnimationFrame(() => listRef.current?.focus());
      }
    },
    [selectedId, pick, lang],
  );

  const onPickFiles = (list: FileList | null, fromFolder: boolean) => {
    if (!list) return;
    const sources: BatchSource[] = Array.from(list).map((f) => ({
      kind: 'file' as const,
      file: f,
      relPath: fromFolder ? ((f as File & { webkitRelativePath?: string }).webkitRelativePath || undefined) : undefined,
    }));
    addSources(sources);
  };

  // ---- item mutations ----
  const patchItem = (id: string, patch: Partial<BatchItem<R>>, reprocess = false) => {
    if (reprocess) {
      bumpRev(id);
      // The new result has not been looked at yet: it needs a fresh pick (click / ↑↓) to count as reviewed.
      if (userPickRef.current === id) userPickRef.current = null;
    }
    setItems((prev) =>
      prev.map((it) =>
        it.id !== id ? it : reprocess
          ? { ...requeueBatchItem(it, editRev > lastSaveRev, canSave), ...patch, reviewed: false }
          : { ...it, ...patch },
      ),
    );
    setEditRev((r) => r + 1);
  };

  const setNote = (id: string, note: string) => {
    // A note only reaches the output through the report (tracked by noteRev) — unless the operation
    // re-processes on notes, it does not make the written files outdated.
    noteRevRef.current += 1;
    setNoteRev((r) => r + 1);
    if (!opRef.current.reprocessOnNoteChange) {
      setItems((prev) => prev.map((it) => (it.id === id ? { ...it, note } : it)));
      return;
    }
    patchItem(id, { note });
    // The current result no longer matches the note: Save waits until it is re-processed.
    const timers = noteTimers.current;
    const prevTimer = timers.get(id);
    if (prevTimer) clearTimeout(prevTimer);
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id);
        setNotesPending(timers.size);
        patchItem(id, {}, true);
      }, 400),
    );
    setNotesPending(timers.size);
  };

  const setFields = (id: string, patch: Record<string, string | undefined>, opts?: { quiet?: boolean }) => {
    bumpRev(id);
    setItems((prev) =>
      prev.map((it) => {
        if (it.id !== id) return it;
        const fields = { ...(it.fields ?? {}) };
        for (const [k, v] of Object.entries(patch)) {
          if (v === undefined) delete fields[k];
          else fields[k] = v;
        }
        return { ...requeueBatchItem(it, editRev > lastSaveRev, canSave), fields };
      }),
    );
    if (!opts?.quiet) setEditRev((r) => r + 1);
  };
  const itemApi = (id: string): BatchItemApi => ({
    setFields: (patch, opts) => setFields(id, patch, opts),
    itemCount: items.length,
    focusPreview: zoomPanEnabled ? focusPreview : undefined,
    resetPreview: zoomPanEnabled ? resetPreviewZoom : undefined,
    // Declared further down; only called from event handlers after render.
    apply: operation.applyToDrawing && id === selectedId ? () => applySelected() : undefined,
    canApply: operation.applyToDrawing && id === selectedId ? canApplySelected : undefined,
    applied: operation.applyToDrawing ? applied.has(id) : undefined,
  });

  const setOverride = (item: BatchItem<R>, ruleId: string, value: boolean | undefined) => {
    const next = { ...item.overrides };
    if (value === undefined) delete next[ruleId];
    else next[ruleId] = value;
    patchItem(item.id, { overrides: next }, true);
  };

  const removeItem = (id: string) => {
    abortRun(id);
    const idx = visible.findIndex((v) => v.id === id);
    setItems((prev) => prev.filter((it) => it.id !== id));
    revRef.current.delete(id);
    const t = noteTimers.current.get(id);
    if (t) {
      clearTimeout(t);
      noteTimers.current.delete(id);
      setNotesPending(noteTimers.current.size);
    }
    opRef.current.onRemoveItems?.([id]);
    const nextSel = visible[idx + 1] ?? visible[idx - 1] ?? null;
    pick(nextSel ? nextSel.id : null);
    setEditRev((r) => r + 1);
  };

  const retryErrors = () => {
    setItems((prev) =>
      prev.map((it) => {
        if (it.status !== 'error') return it;
        bumpRev(it.id);
        return { ...it, status: 'queued' };
      }),
    );
    // Recovered files are new, unsaved output (Close asks again; an open overwrite prompt is stale).
    setEditRev((r) => r + 1);
  };

  // ---- report + save ----
  const reportBase = operation.reportBase ?? `${operation.id}-report`;
  const buildReports = (list: readonly BatchItem<R>[], op: BatchOperation<R> = opRef.current, notSaved: readonly string[] = []) => {
    const rows = list.map((it) => ({ ...baseBatchReportRow(it), ...(op.reportFields?.(it) ?? {}) }));
    const csv = buildBatchCsv(rows);
    const json = JSON.stringify(
      {
        operation: op.id,
        title: op.title,
        createdAt: new Date().toISOString(),
        ...(op.reportMeta?.(list) ?? {}),
        summary: batchReportSummary(summarizeBatch(list, effectiveCanSave(op))),
        ...(notSaved.length > 0 ? { notSaved } : {}),
        items: op.reportItemMeta ? rows.map((row, i) => ({ ...row, ...op.reportItemMeta?.(list[i]) })) : rows,
      },
      null,
      2,
    );
    return { csv, json };
  };

  /**
   * Everything one Save writes, built once from ONE operation state: output bytes, final names,
   * report texts and the edit revision. If the settings or any saved item change while the
   * (possibly async) outputs are being built, the snapshot is rejected — a Save never mixes two
   * settings. The overwrite prompt confirms exactly this snapshot.
   */
  type SaveSnapshot = SaveSnapshotState;

  const buildSnapshot = async (): Promise<SaveSnapshot | 'changed'> => {
    const op = opRef.current;
    const configAtStart = op.configKey;
    const outputAtStart = op.outputKey ?? '';
    const revAtStart = editRevRef.current;
    const noteRevAtStart = noteRevRef.current;
    const depsAtStart = saveDepsRef.current;
    const list = itemsRef.current;
    const saveable = list.filter((it) => isBatchItemSaveable(it, effectiveCanSave(op)));
    const blocked = collectUnsaveableIncludedItems(list, {
      saveCustomSources: op.saveCustomSources,
      saveBlocker: op.saveBlocker,
      canSave: op.canSave,
      formatError: shown,
      noOutputReason: batchText(BATCH_SAVE_TEXT.noOutput, lang),
    }).map((s) => `${s.fileName} (${s.reason.replace(/[.。]$/u, '')})`);
    const revs = new Map(saveable.map((it) => [it.id, revRef.current.get(it.id) ?? 0]));
    const names = uniquifyBatchFileNames(saveable.map((it) => buildBatchOutputFileName(batchItemOutputName(it), naming)));
    const files: BatchSaveFile[] = [];
    const itemIds: string[] = [];
    const failed: string[] = [];
    for (let i = 0; i < saveable.length; i++) {
      const it = saveable[i];
      try {
        const out = await op.buildOutput(it);
        if (!out) {
          failed.push(it.fileName);
          continue;
        }
        files.push({ ...out, fileName: names[i] });
        itemIds.push(it.id);
      } catch (err) {
        failed.push(`${it.fileName} (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    const withReport = includeReportRef.current;
    // Any edit (note, include, remove, exception), setting or naming change during an async build → no write.
    if (
      opRef.current.configKey !== configAtStart ||
      (opRef.current.outputKey ?? '') !== outputAtStart ||
      editRevRef.current !== revAtStart ||
      (withReport && noteRevRef.current !== noteRevAtStart) ||
      saveDepsRef.current !== depsAtStart ||
      saveable.some((it) => (revRef.current.get(it.id) ?? 0) !== revs.get(it.id))
    )
      return 'changed';
    let reports: SaveSnapshot['reports'] = null;
    if (withReport) {
      // "savedAs" in the report = this Save only (an earlier ZIP name never leaks in).
      const savedItems = list.map((it) => {
        const idx = itemIds.indexOf(it.id);
        return { ...it, savedAs: idx >= 0 ? files[idx].fileName : undefined };
      });
      reports = buildReports(savedItems, op, [...failed, ...blocked]);
    }
    return { files, itemIds, failed, blocked, reports, rev: revAtStart, configKey: configAtStart, outputKey: outputAtStart, deps: depsAtStart, noteRev: noteRevAtStart };
  };

  /** Does the snapshot still describe what the studio would write now? */
  const snapshotCurrent = (snap: SaveSnapshot) =>
    snap.rev === editRevRef.current &&
    snap.configKey === opRef.current.configKey &&
    snap.outputKey === (opRef.current.outputKey ?? '') &&
    snap.deps === saveDepsRef.current &&
    // Notes reach the files only through the report.
    (!snap.reports || snap.noteRev === noteRevRef.current);
  const STALE = 'settings, names or files changed during the save';
  const CLOSED = 'the studio was closed';

  const markSaved = (snap: SaveSnapshot, onlyNames?: ReadonlySet<string>) => {
    const byId = new Map(
      snap.itemIds.map((id, i) => [id, snap.files[i].fileName] as const).filter(([, name]) => !onlyNames || onlyNames.has(name)),
    );
    setItems((prev) => prev.map((it) => (byId.has(it.id) ? { ...it, savedAs: byId.get(it.id) } : it)));
    // Edits made while a prompt was open stay "unsaved"; a partial save (stopped write or files whose
    // output could not be built) leaves the batch unsaved, so Close still asks.
    if (!onlyNames && snap.failed.length === 0) setLastSaveRev(snap.rev);
    // Notes count as saved only when a report holding them was written.
    if (!onlyNames && snap.reports) setNotesSavedRev((r) => Math.max(r, snap.noteRev));
  };

  const snapshotTargets = (snap: SaveSnapshot) => [
    ...snap.files.map((f) => ({ name: f.fileName, data: new Blob([f.bytes as unknown as BlobPart], { type: f.mimeType ?? 'application/octet-stream' }) as Blob | string, report: false })),
    ...(snap.reports
      ? [
          { name: `${reportBase}.csv`, data: snap.reports.csv as Blob | string, report: true },
          { name: `${reportBase}.json`, data: snap.reports.json as Blob | string, report: true },
        ]
      : []),
  ];

  const existingIn = async (dir: BrowserDirHandle, names: readonly string[]) => {
    const existing: string[] = [];
    for (const name of names) {
      try {
        await dir.getFileHandle(name);
        existing.push(name);
      } catch (err) {
        const n = (err as { name?: string } | null)?.name;
        // A folder with that name is a collision too; any other error (permissions…) stops the save.
        if (n === 'TypeMismatchError') existing.push(name);
        else if (n !== 'NotFoundError') throw err;
      }
    }
    return existing;
  };

  /**
   * Write a snapshot. Only names in `confirmed` may already exist; every other target is re-checked
   * right before it is written, and a file that appeared since the check stops the save untouched.
   * A failure part-way reports exactly which files were written.
   */
  const writeToFolder = async (dir: BrowserDirHandle, snap: SaveSnapshot, confirmed: ReadonlySet<string>) => {
    const written: string[] = [];
    let overwrote = 0;
    let overwroteReports = 0;
    try {
      for (const t of snapshotTargets(snap)) {
        if (confirmed.has(t.name)) {
          if (t.report) overwroteReports += 1;
          else overwrote += 1;
        } else if ((await existingIn(dir, [t.name])).length > 0) {
          throw new Error(batchText(BATCH_SAVE_TEXT.appeared, lang, { name: t.name }));
        }
        // Every await can let an edit (or Discard & Close) in: never write a snapshot that no longer
        // holds — checked again right before the bytes go out.
        if (closedRef.current) throw new Error(CLOSED);
        if (!snapshotCurrent(snap)) throw new Error(STALE);
        const fh = await dir.getFileHandle(t.name, { create: true });
        // getFileHandle(create) already made an empty file: any failure before the commit removes it
        // again when the name was free (never touch a confirmed, pre-existing file).
        const dropNew = async () => {
          if (!confirmed.has(t.name)) await dir.removeEntry?.(t.name).catch(() => undefined);
        };
        let w: Awaited<ReturnType<typeof fh.createWritable>>;
        try {
          w = await fh.createWritable();
        } catch (err) {
          await dropNew();
          throw err;
        }
        if (closedRef.current || !snapshotCurrent(snap)) {
          await (w as { abort?: () => Promise<void> }).abort?.();
          // getFileHandle(create) already made an empty file: remove it again when the name was
          // checked to be free (never touch a confirmed, pre-existing file).
          if (!confirmed.has(t.name)) await dir.removeEntry?.(t.name).catch(() => undefined);
          throw new Error(closedRef.current ? CLOSED : STALE);
        }
        try {
          await w.write(t.data);
        } catch (err) {
          // Disk full / I/O error: discard the half-written stream and the empty new file.
          await (w as { abort?: () => Promise<void> }).abort?.().catch(() => undefined);
          if (!confirmed.has(t.name)) await dir.removeEntry?.(t.name).catch(() => undefined);
          throw err;
        }
        // Discard & Close / an edit during the write: the bytes are still in the swap file — drop
        // them instead of committing an outdated (or abandoned) file.
        if (closedRef.current || !snapshotCurrent(snap)) {
          await (w as { abort?: () => Promise<void> }).abort?.();
          if (!confirmed.has(t.name)) await dir.removeEntry?.(t.name).catch(() => undefined);
          throw new Error(closedRef.current ? CLOSED : STALE);
        }
        try {
          // Chromium commits (and checks quota) in close(): a failure there must not leave a 0-byte file.
          await w.close();
          noteFileWrite(t.name);
        } catch (err) {
          await (w as { abort?: () => Promise<void> }).abort?.().catch(() => undefined);
          await dropNew();
          throw err;
        }
        written.push(t.name);
      }
      // An edit during the LAST write/close has no next iteration to catch it.
      if (closedRef.current) throw new Error(CLOSED);
      if (!snapshotCurrent(snap)) throw new Error(STALE);
    } catch (err) {
      const msg0 = err instanceof Error ? err.message : String(err);
      if (msg0 === CLOSED) {
        // The studio is gone: leave a trace in the log of what reached the folder.
        onLog?.(`${opRef.current.title}: ${saveClosedText(written, lang)}`);
        return;
      }
      // Files written from a snapshot that is no longer current are NOT marked "✓ saved".
      if (msg0 !== STALE) markSaved(snap, new Set(written));
      const shown = written.slice(0, 5).join(', ') + (written.length > 5 ? '…' : '');
      const text = saveStoppedText(msg0 === STALE ? batchText(BATCH_SAVE_TEXT.stale, lang) : msg0, written.length, shown, lang);
      setBanner({ kind: 'error', text });
      onLog?.(`${opRef.current.title}: ${text}`);
      return;
    }
    markSaved(snap);
    const msg = folderSavedText(
      { count: snap.files.length, folder: dir.name, withReport: Boolean(snap.reports), overwrote, overwroteReports },
      lang,
    );
    setBanner({ ...notSavedBanner(snap, msg), saveReceipt: true });
    onLog?.(`${opRef.current.title}: ${msg}`);
  };

  // The save result in the command history: the studio title and the text, both shown in the UI language.
  const logSave = (title: string, text: HistoryText) => onLog?.(historyLine('{title}: {text}', { title: historyPart(title), text }));

  const notSavedBanner = (snap: SaveSnapshot, msg: string): { kind: 'ok' | 'warn'; text: string } => {
    const left = [...snap.failed, ...snap.blocked];
    return left.length > 0
      ? { kind: 'warn', text: `${msg} ${__tr("Not saved")}: ${left.join(', ')}` }
      : { kind: 'ok', text: msg };
  };

  const handleSave = async () => {
    if (savingRef.current || saving || notesPending > 0 || firstConfig.current !== operation.configKey) return;
    savingRef.current = true;
    setOverwritePrompt(null);
    setSaving(true);
    try {
      const built = await buildSnapshot();
      if (closedRef.current) return; // Discard & Close while the outputs were built: nothing happens
      // The field the user just typed in committed as Save was pressed (its blur re-queues the files): save the new
      // result once it is processed, instead of asking for Save again.
      if (built === 'changed' && performance.now() - savePressAtRef.current < 1500) {
        saveIntentRef.current = { at: savePressAtRef.current, armed: true };
        return;
      }
      if (built === 'changed') {
        setBanner({
          kind: 'warn',
          text: __tr("Settings or files changed while saving — nothing was written. Wait for processing to finish, then Save again."),
        });
        return;
      }
      const snap = built;
      if (snap.files.length === 0) {
        setBanner({
          kind: 'warn',
          text:
            items.length === 0
              ? trFmt("Nothing to save yet — click “+ Add Files…” or drop {v0} files here.", { v0: operation.acceptLabel }, lang)
              : items.every((it) => isSaveExcluded(it))
                ? inPlaceText('nothing', operation.applyToDrawing?.label ?? __tr("Apply"), operation.acceptLabel, lang)
                : snap.blocked.length > 0
                  ? nothingToSaveBlockedText(snap.blocked, lang)
                  : trFmt("Nothing to save — every file is excluded, still processing or has no output{v0}. Tick “Save” on a row or fix the errors first.", { v0: snap.failed.length > 0 ? ` (${snap.failed.join(', ')})` : '' }, lang),
        });
        return;
      }
      if (!operation.downloadOnly && saveTarget === 'folder' && supportsDirectoryPicker()) {
        let dir: BrowserDirHandle;
        try {
          dir = await (window as unknown as { showDirectoryPicker: (o: unknown) => Promise<BrowserDirHandle> }).showDirectoryPicker({ mode: 'readwrite' });
        } catch {
          setBanner({
            kind: 'info',
            text: __tr("Folder selection cancelled — nothing was written."),
          });
          return;
        }
        const existing = await existingIn(dir, snapshotTargets(snap).map((t) => t.name));
        if (!snapshotCurrent(snap)) {
          setBanner({
            kind: 'info',
            text: __tr("Something changed while the folder was checked — nothing was written. Press Save again."),
          });
          return;
        }
        if (existing.length > 0) {
          // "Overwrite" writes exactly this snapshot and only these names — nothing is recomputed.
          setOverwritePrompt({ dir, snap, existing });
          return;
        }
        await writeToFolder(dir, snap, new Set());
      } else if (operation.directSingleFileDownload && snap.files.length === 1 && !snap.reports) {
        const single = snap.files[0];
        onDownload(
          new Blob([single.bytes as unknown as BlobPart], { type: single.mimeType ?? 'application/octet-stream' }),
          single.fileName,
        );
        markSaved(snap);
        const msg = trFmt("Saved {v0}.", { v0: single.fileName }, lang);
        setBanner({ ...notSavedBanner(snap, msg), saveReceipt: true });
        onLog?.(`${operation.title}: ${msg}`);
      } else {
        const zipEntries: Array<{ name: string; data: Uint8Array | string }> = snap.files.map((f) => ({ name: f.fileName, data: f.bytes }));
        if (snap.reports) zipEntries.push({ name: `${reportBase}.csv`, data: snap.reports.csv }, { name: `${reportBase}.json`, data: snap.reports.json });
        const zip = createZipArchive(zipEntries);
        const zipName = operation.archiveName?.(snap.files.map(f => f.fileName)) ?? `${operation.id}-${snap.files.length}-${snap.files.length === 1 ? 'file' : 'files'}.zip`;
        onDownload(new Blob([zip as unknown as BlobPart], { type: 'application/zip' }), zipName);
        markSaved(snap);
        const msg = zipSavedText(snap.files.length, zipName, Boolean(snap.reports), lang);
        setBanner({ ...notSavedBanner(snap, msg), saveReceipt: true });
        onLog?.(`${operation.title}: ${msg}`);
      }
    } catch (err) {
      const em = err instanceof Error ? err.message : String(err);
      setBanner({
        kind: 'error',
        text: saveFailedText(em, !operation.downloadOnly, lang),
      });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  /** Confirmed overwrite: re-check the folder; a NEW collision asks again instead of writing. */
  const confirmOverwrite = async () => {
    const p = overwritePrompt;
    if (!p || savingRef.current) return;
    savingRef.current = true;
    setOverwritePrompt(null);
    setSaving(true);
    try {
      if (!snapshotCurrent(p.snap)) {
        setBanner({ kind: 'info', text: batchText(BATCH_SAVE_TEXT.changedSincePressed, lang) });
        return;
      }
      const now = await existingIn(p.dir, snapshotTargets(p.snap).map((t) => t.name));
      if (!snapshotCurrent(p.snap)) {
        setBanner({ kind: 'info', text: __tr("Something changed while the folder was checked — nothing was written. Press Save again.") });
        return;
      }
      const confirmed = new Set(p.existing);
      if (now.some((n) => !confirmed.has(n))) {
        setOverwritePrompt({ ...p, existing: now });
        setBanner({ kind: 'warn', text: batchText(BATCH_SAVE_TEXT.moreFilesAppeared, lang) });
        return;
      }
      await writeToFolder(p.dir, p.snap, confirmed);
    } catch (err) {
      setBanner({ kind: 'error', text: saveFailedText(err instanceof Error ? err.message : String(err), false, lang) });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const downloadReport = (kind: 'csv' | 'json') => {
    const { csv, json } = buildReports(items);
    setNotesSavedRev(noteRevRef.current); // the downloaded report holds every note
    onDownload(
      new Blob([kind === 'csv' ? csv : json], { type: kind === 'csv' ? 'text/csv' : 'application/json' }),
      `${reportBase}.${kind}`,
    );
  };

  // ---- close / keyboard ----
  const requestClose = useCallback(() => {
    // Repeated close requests must leave the choice to the explicit Discard button.
    if (unsaved || saving) {
      setConfirmClose(true);
      return;
    }
    onClose();
  }, [unsaved, saving, onClose]);
  // The question goes away once nothing is unsaved any more (e.g. the last unsaved file was unticked
  // while it was open): it never shows a stale "0 files" text, and the next Close asks again if needed.
  useEffect(() => {
    if (confirmClose && !unsaved && !saving) setConfirmClose(false);
  }, [confirmClose, unsaved, saving]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (hidden) return;
      const t = e.target as HTMLElement | null;
      if (e.key === 'Escape') {
        if (t && t.tagName === 'INPUT' && (t as HTMLInputElement).type === 'search' && (t as HTMLInputElement).value) return;
        e.preventDefault();
        e.stopPropagation();
        if (overwritePrompt) {
          setOverwritePrompt(null);
          return;
        }
        // Esc on the "not saved" question means "keep working" — only the button discards.
        if (confirmClose) {
          setConfirmClose(false);
          return;
        }
        if (operationRef.current.onEscape?.()) return;
        // Esc in Full-Browser Preview returns to the split studio first without discarding or closing.
        if (previewExpanded) {
          setPreviewExpanded(false);
          return;
        }
        requestClose();
        return;
      }
      if (confirmClose || overwritePrompt) return;
      const ur = undoRedoRef.current;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (ur.undo || ur.redo)) {
        const k = e.key.toLowerCase();
        const inText =
          t &&
          ((t.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'range'].includes((t as HTMLInputElement).type)) ||
            t.tagName === 'TEXTAREA' ||
            t.isContentEditable);
        if (!inText && k === 'z' && !e.shiftKey && ur.undo) {
          e.preventDefault();
          ur.undo();
          return;
        }
        if (!inText && ((k === 'y' && !e.shiftKey) || (k === 'z' && e.shiftKey)) && ur.redo) {
          e.preventDefault();
          ur.redo();
          return;
        }
      }
      if (!zoomPanEnabled || !selected || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      const textLike =
        t &&
        ((t.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'range'].includes((t as HTMLInputElement).type)) ||
          t.tagName === 'SELECT' ||
          t.tagName === 'TEXTAREA' ||
          t.isContentEditable);
      if (textLike) return;
      if (e.key === 'f' || e.key === 'F') {
        if (e.repeat || e.isComposing) return;
        if (!previewExpanded && !canZoomSelected) return;
        e.preventDefault();
        setPreviewExpanded((v) => !v);
      } else if (canZoomSelected && (e.key === '+' || e.key === '=')) {
        e.preventDefault();
        zoomPreviewAt(1.4, 0, 0);
      } else if (canZoomSelected && (e.key === '-' || e.key === '_')) {
        e.preventDefault();
        zoomPreviewAt(1 / 1.4, 0, 0);
      } else if (canZoomSelected && e.key === '0') {
        e.preventDefault();
        resetPreviewZoom();
      } else if (
        previewExpanded &&
        ['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp'].includes(e.key) &&
        visible.length > 0 &&
        !(t && t.tagName === 'INPUT' && (t as HTMLInputElement).type === 'range') &&
        t?.getAttribute('role') !== 'slider' &&
        (!t || !cardRef.current?.contains(t))
      ) {
        e.preventDefault();
        const cur = visible.findIndex((v) => v.id === selectedId);
        const ni = nextBatchIndex(cur, visible.length, e.key);
        if (ni >= 0) pick(visible[ni].id);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [
    requestClose,
    overwritePrompt,
    confirmClose,
    previewExpanded,
    hidden,
    zoomPanEnabled,
    canZoomSelected,
    selected,
    zoomPreviewAt,
    resetPreviewZoom,
    visible,
    selectedId,
    pick,
  ]);

  const onListKeyDown = (e: React.KeyboardEvent) => {
    const target = e.target as HTMLElement;
    const cellInput = target.dataset.bfsCell;
    const inNote = Boolean(cellInput);
    if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End'].includes(e.key)) {
      if (inNote && (e.key === 'Home' || e.key === 'End')) return;
      e.preventDefault();
      const cur = visible.findIndex((v) => v.id === selectedId);
      const ni = nextBatchIndex(cur, visible.length, e.key);
      if (ni >= 0) {
        pick(visible[ni].id);
        if (inNote) {
          requestAnimationFrame(() => {
            listRef.current
              ?.querySelector<HTMLInputElement>(`[data-row-id="${visible[ni].id}"] [data-bfs-cell="${cellInput}"]`)
              ?.focus();
          });
        }
      }
      return;
    }
    if (inNote) return;
    // Buttons, checkboxes and selects inside the grid keep their own Space/Enter/Delete behaviour.
    if (target !== e.currentTarget && ['BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'A'].includes(target.tagName)) return;
    if (e.key === ' ' && selected && !isSaveExcluded(selected)) {
      e.preventDefault();
      patchItem(selected.id, { include: !selected.include });
    } else if (e.key === 'Delete' && selected) {
      e.preventDefault();
      removeItem(selected.id);
    } else if (e.key === 'Enter' && selected) {
      e.preventDefault();
      listRef.current
        ?.querySelector<HTMLInputElement>(`[data-row-id="${selected.id}"] [data-bfs-cell]`)
        ?.focus();
    }
  };

  /** ↑/↓/PgUp/PgDn anywhere in the studio (outside text fields) browse the list. */
  const onCardKeyDown = (e: React.KeyboardEvent) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    if (!['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp'].includes(e.key)) return;
    const t = e.target as HTMLElement;
    const textLike = t.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit'].includes((t as HTMLInputElement).type);
    if (textLike || t.tagName === 'SELECT' || t.tagName === 'TEXTAREA' || t.isContentEditable || t.getAttribute('role') === 'slider') return;
    if (visible.length === 0) return;
    e.preventDefault();
    const cur = visible.findIndex((v) => v.id === selectedId);
    const ni = nextBatchIndex(cur, visible.length, e.key);
    if (ni >= 0) pick(visible[ni].id);
  };

  const toggleSort = (key: string) => {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir('asc');
    }
  };

  // ---- drag & drop ----
  const onDragEnter = (e: React.DragEvent) => {
    if (!Array.from(e.dataTransfer.types).includes('Files')) return;
    e.preventDefault();
    dragDepth.current += 1;
    setDragOver(true);
  };
  const onDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragOver(false);
  };
  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepth.current = 0;
    setDragOver(false);
    addSources(await collectDroppedSources(e.dataTransfer));
  };

  const blockedReason = (it: BatchItem<R>): string | null =>
    it.result && (it.status === 'ready' || it.status === 'warning') ? (operation.saveBlocker?.(it) ?? null) : null;

  const processingCount = summary.pending;
  const skippedBeforeSave = useMemo(
    () =>
      collectUnsaveableIncludedItems(items, {
        saveCustomSources: operation.saveCustomSources,
        saveBlocker: operation.saveBlocker,
        canSave: operation.canSave,
        formatError: (err) => writtenHistoryLine(err, uiLang) ?? err,
        noOutputReason: batchText(BATCH_SAVE_TEXT.noOutput, lang),
      }),
    [items, operation, uiLang, lang],
  );
  const jumpToFirstSkipped = () => {
    const first = skippedBeforeSave[0];
    if (!first) return;
    if (!visible.some((v) => v.id === first.id)) {
      setSearch('');
      setFilter('all');
    }
    pick(first.id);
  };
  // The Save whose click was lost to a settings change (saveIntentRef): run it when the files are ready again.
  useEffect(() => {
    if (!saveIntentRef.current?.armed || processingCount > 0 || notesPending > 0 || saving || savingRef.current) return;
    saveIntentRef.current = null;
    void handleSave();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [processingCount, notesPending, saving]);
  const selIdx = selected ? visible.findIndex((v) => v.id === selected.id) : -1;
  const applyAction = operation.applyToDrawing;
  const applyAllowedForSelected = Boolean(
    selected && applyAction && (selected.source.kind === 'custom' || Boolean(applyAction.allowUploadedFiles)),
  );
  const canApplySelected = Boolean(
    selected &&
      applyAction &&
      applyAllowedForSelected &&
      (selected.status === 'ready' || selected.status === 'warning') &&
      notesPending === 0 &&
      (applyAction.oneShot === false || !applied.has(selected.id)) &&
      applyAction.canApply(selected),
  );
  /**
   * Apply to the drawing, then close only when that discards nothing: with other (unsaved) files
   * in the batch the studio stays open — Apply never throws batch work away.
   */
  const applySelected = () => {
    if (!selected || !applyAction) return;
    // A value typed just before Apply is committed on blur, which re-processes the file. Applying the result
    // on screen then would apply the OLD value (UX test R3) — wait for the fresh result and apply that.
    // The settings ref alone is not enough: the config effect may already have run while this click still sees the
    // row as "ready" with its old result — so compare with the settings the result was computed with.
    const resultCfg = resultConfigRef.current.get(selected.id);
    const stale =
      firstConfig.current !== opRef.current.configKey ||
      (resultCfg !== undefined && resultCfg !== opRef.current.configKey) ||
      selected.status === 'queued' ||
      selected.status === 'processing';
    if (stale && applyAllowedForSelected && (applyAction.oneShot === false || !applied.has(selected.id))) {
      setPendingApplyId(selected.id);
      setBanner({ kind: 'info', text: __tr("Updating the result with your new value — it is applied as soon as it is ready.") });
      return;
    }
    if (!canApplySelected) return;
    const tokenBefore = props.drawingToken;
    const result = applyAction.apply(selected, { itemCount: items.length });
    if (typeof result === 'string') {
      setBanner({ kind: 'error', text: result });
      return;
    }
    if (result === false) return;
    if (tokenBefore !== undefined) applyTokensRef.current.set(selected.id, { before: tokenBefore, after: undefined });
    lastAppliedRef.current = selected.id;
    // One-shot: the row's result was computed from the drawing BEFORE Apply — applying it again (or
    // after re-processing that old snapshot) would add its joined contours a second time.
    const appliedRev = revRef.current.get(selected.id) ?? 0;
    setApplied((m) => new Map(m).set(selected.id, appliedRev));
    // Applying a result means it was looked at: it no longer counts as not reviewed (UX test R5).
    if (!selected.reviewed) setItems((prev) => prev.map((it) => (it.id === selected.id ? { ...it, reviewed: true } : it)));
    // Close only when nothing else is in the studio: any other file (processed or not) or a note
    // keeps it open, so Apply never throws batch work away.
    const otherWork = items.some((it) => it.id !== selected.id) || selected.note.trim() !== '';
    if (!otherWork) {
      if (applyAction.stayAfterApply && props.onPeekChange) setPeek(true);
      else onClose();
      return;
    }
    setBanner({
      kind: 'ok',
      text: trFmt("{v0}: done (Ctrl+Z undoes it). The studio stays open for your other files.", { v0: applyAction.label }, lang),
    });
    // Step aside only when the parent can release its modal lock (otherwise Undo on the canvas would be blocked).
    if (props.onPeekChange) setPeek(true);
  };
  // Pending Apply (see applySelected): fire once the selected file's fresh result is in; drop it if the file
  // changes, fails, or can no longer be applied.
  useEffect(() => {
    if (!pendingApplyId) return;
    if (!selected || selected.id !== pendingApplyId || selected.status === 'error') {
      setPendingApplyId(null);
      return;
    }
    const resultCfg = resultConfigRef.current.get(selected.id);
    if (
      firstConfig.current !== operation.configKey ||
      (resultCfg !== undefined && resultCfg !== operation.configKey) ||
      selected.status === 'queued' ||
      selected.status === 'processing'
    )
      return;
    setPendingApplyId(null);
    if (canApplySelected) applySelected();
  });
  // Back from the peek: focus returns to the studio card.
  const peekWasOn = useRef(false);
  const onPeekChangeRef = useRef(props.onPeekChange);
  onPeekChangeRef.current = props.onPeekChange;
  useEffect(() => {
    if (peekWasOn.current === peek) return;
    if (!peek) cardRef.current?.focus();
    peekWasOn.current = peek;
    onPeekChangeRef.current?.(peek);
  }, [peek]);
  const parentPeekRef = useRef(props.peeking);
  useEffect(() => {
    if (parentPeekRef.current === true && props.peeking === false) setPeek(false);
    parentPeekRef.current = props.peeking;
  }, [props.peeking]);

  const headerCell = (key: string, label: string, title?: string, align?: string) => (
    <th
      key={key}
      scope="col"
      data-col={key}
      className={`bfs-th ${align ? `bfs-${align}` : ''}`}
      aria-sort={sortKey === key ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button
        type="button"
        className="bfs-sort-btn"
        data-testid={`bfs-sort-${key}`}
        title={title ?? (trFmt("Sort by {v0}", { v0: label }, lang))}
        onClick={() => toggleSort(key)}
      >
        {label}
        {sortKey === key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
      </button>
    </th>
  );

  const filterChip = (f: BatchStatusFilter, label: string, count?: number) => (
    <button
      key={f}
      type="button"
      className={`bfs-chip ${filter === f ? 'active' : ''}`}
      aria-pressed={filter === f}
      data-testid={`bfs-filter-${f}`}
      onClick={() => setFilter(f)}
    >
      {label}
      {count !== undefined ? ` (${count})` : ''}
    </button>
  );

  // Memoize table rows so high-frequency preview zoom/pan/slider updates never re-render 100+ file rows.
  const rowActionsRef = useRef({ pick, patchItem, setNote, setFields, removeItem });
  rowActionsRef.current = { pick, patchItem, setNote, setFields, removeItem };
  const tableRows = useMemo(() => {
    const statusMap = STATUS_LABEL;
    const applyLabel = operation.applyToDrawing?.label ?? (__tr("Apply"));
    return visible.map((it) => {
      const isSel = it.id === selectedId;
      const excludedFromSave = operation.saveCustomSources === false && it.source.kind === 'custom';
      const blocked =
        it.result && (it.status === 'ready' || it.status === 'warning') ? (operation.saveBlocker?.(it) ?? null) : null;
      return (
        <tr
          key={it.id}
          data-row-id={it.id}
          data-testid="bfs-row"
          data-file={it.fileName}
          data-status={it.status}
          data-highlighted={operation.isRowHighlighted?.(it) || undefined}
          aria-selected={isSel}
          className={`bfs-row ${isSel ? 'selected' : ''} ${it.include ? '' : 'excluded'} bfs-status-${it.status}`}
          onMouseDown={() => rowActionsRef.current.pick(it.id)}
        >
          <td className="bfs-center bfs-save-cell">
            {excludedFromSave ? (
              <span
                className="bfs-inplace"
                data-testid="bfs-inplace"
                title={
                  trFmt("Not part of the batch Save — use “{v0}” to change the open drawing in place", { v0: applyLabel }, lang)
                }
                aria-label={__tr("Changed in place, not saved with the batch")}
              >
                ✎
              </span>
            ) : (
              <>
                <input
                  type="checkbox"
                  aria-label={trFmt("Save {v0}", { v0: it.fileName }, lang)}
                  data-testid="bfs-include"
                  checked={it.include}
                  // Picking on mouse-down can scroll the row out from under the pointer before mouse-up.
                  onMouseDown={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    rowActionsRef.current.patchItem(it.id, { include: e.target.checked });
                    rowActionsRef.current.pick(it.id);
                  }}
                />
                {/* A ticked row that Save will still leave out (operation's saveBlocker) must not look "will be saved". */}
                {it.include && blocked && (
                  <span
                    className="bfs-blocked"
                    data-testid="bfs-blocked"
                    title={trFmt("Left out of Save until fixed: {v0}", { v0: blocked }, lang)}
                    aria-label={trFmt("Left out of Save: {v0}", { v0: blocked }, lang)}
                  >
                    ⛔
                  </span>
                )}
              </>
            )}
          </td>
          <td className="bfs-right bfs-dim">{orderIndex.get(it.id)}</td>
          <td className="bfs-file" title={it.relPath ?? it.fileName}>
            <span className="bfs-file-name">{it.fileName}</span>
            {it.sizeBytes !== undefined && <span className="bfs-dim"> · {formatBatchBytes(it.sizeBytes)}</span>}
            {it.savedAs && <span className="bfs-saved" title={trFmt("Saved as {v0}", { v0: it.savedAs }, lang)}> ✓ {__tr("saved")}</span>}
            {!it.reviewed && (it.status === 'ready' || it.status === 'warning') && (
              <span className="bfs-unseen" title={__tr("Not reviewed yet")} aria-label={__tr("Not reviewed yet")}>
                ●
              </span>
            )}
          </td>
          <td>
            <span className={`bfs-status bfs-status-pill-${it.status}`} title={it.error ? shown(it.error) : ''}>
              {statusMap[it.status] ?? it.status}
            </span>
          </td>
          <td className="bfs-note-cell">
            <input
              type="text"
              className="bfs-note"
              data-testid="bfs-note-input"
              data-bfs-cell="note"
              aria-label={trFmt("Note for {v0}", { v0: it.fileName }, lang)}
              placeholder={__tr("Note…")}
              value={it.note}
              onFocus={() => rowActionsRef.current.pick(it.id)}
              onChange={(e) => rowActionsRef.current.setNote(it.id, e.target.value)}
            />
          </td>
          <td className="bfs-warn-cell" title={[...it.warnings, it.error ?? ''].filter(Boolean).map(shown).join('\n')}>
            {it.error ? <span className="bfs-err-text">{shown(it.error)}</span> : it.warnings.length > 0 ? `⚠ ${it.warnings.length}` : ''}
          </td>
          {operation.columns.map((c) => {
            if (c.editable?.readOnly?.(it)) {
              return <td key={c.id} data-col={c.id}>{c.render?.(it)}</td>;
            }
            if (c.editable) {
              const own = it.fields?.[c.id];
              return (
                <td key={c.id} className="bfs-edit-cell" data-col={c.id}>
                  <input
                    type="text"
                    className={`bfs-note bfs-edit ${own !== undefined ? 'bfs-edited' : ''}`}
                    data-testid={`bfs-edit-${c.id}`}
                    data-bfs-cell={c.id}
                    aria-label={`${c.editable.ariaLabel ?? c.header} for ${it.fileName}`}
                    placeholder={c.editable.placeholder ?? ''}
                    maxLength={c.editable.maxLength}
                    onPaste={c.editable.paste && ((e) => {
                      const patch = c.editable?.paste?.(it, e.clipboardData.getData('text/plain'));
                      if (patch) {
                        e.preventDefault();
                        rowActionsRef.current.setFields(it.id, patch);
                      }
                    })}
                    value={own ?? String(c.value(it) ?? '')}
                    title={own ?? String(c.value(it) ?? '')}
                    onFocus={() => rowActionsRef.current.pick(it.id)}
                    onChange={(e) => rowActionsRef.current.setFields(it.id, { [c.id]: e.target.value })}
                  />
                  {own !== undefined && (
                    <button
                      type="button"
                      className="bfs-remove"
                      data-testid={`bfs-reset-${c.id}`}
                      aria-label={trFmt("Reset {v0} for {v1}", { v0: c.header, v1: it.fileName }, lang)}
                      title={__tr("Back to the automatic value")}
                      onClick={(e) => {
                        e.stopPropagation();
                        rowActionsRef.current.setFields(it.id, { [c.id]: undefined });
                      }}
                    >
                      ↺
                    </button>
                  )}
                </td>
              );
            }
            return (
              <td key={c.id} className={c.align ? `bfs-${c.align}` : ''} data-col={c.id}>
                {c.render ? c.render(it) : String(c.value(it) ?? '')}
              </td>
            );
          })}
          <td>
            <button
              type="button"
              className="bfs-remove"
              aria-label={trFmt("Remove {v0} from list", { v0: it.fileName }, lang)}
              title={__tr("Remove from list (Del)")}
              onClick={(e) => {
                e.stopPropagation();
                rowActionsRef.current.removeItem(it.id);
              }}
            >
              ✕
            </button>
          </td>
        </tr>
      );
    });
  }, [visible, selectedId, orderIndex, operation, lang]);

  return (
    <>
    {peek && (
      <div className="bfs-peek-bar" data-operation={operation.id} role="region" aria-label={operation.title} data-testid="bfs-peek-bar">
        <span className="bfs-peek-text" data-testid="bfs-peek-text">
          {lastAppliedRef.current !== null && !applied.has(lastAppliedRef.current)
            ? __tr("Undone — the drawing is back as before. Go back to the studio to apply again or pick another file.")
            : applyAction?.appliedHint
              ? items.length > 1
                ? `${applyAction.appliedHint} ${__tr("Your other files are still in the studio.")}`
                : applyAction.appliedHint
              : __tr("Applied — the result is shown in the drawing (Ctrl+Z undoes it). Your other files are still in the studio.")}
        </span>
        <button type="button" className="btn-primary" data-testid="bfs-peek-back" autoFocus onClick={() => setPeek(false)}>
          {trFmt("Back to {v0}", { v0: operation.title }, props.uiLang)}
        </button>
        {applyAction?.stayAfterApply && (
          <button
            type="button"
            className="btn-secondary"
            data-testid="bfs-peek-close"
            title={__tr("Closes the studio. What you applied stays in the drawing.")}
            onClick={() => {
              // Files whose result is in the drawing are not lost work: close without asking when they are the
              // only unsaved ones (as Apply on a single file always did). Anything else still asks first.
              const onlyApplied =
                !saving &&
                !notesUnsaved &&
                items.every((it) => applied.has(it.id) || !hasUnsavedOutput(it, canSave));
              if (onlyApplied) {
                onClose();
                return;
              }
              setPeek(false);
              requestClose();
            }}
          >
            {__tr("Close the studio")}
          </button>
        )}
      </div>
    )}
    <div
      className="modal-backdrop bfs-backdrop"
      style={hidden ? { display: 'none' } : undefined}
      aria-hidden={hidden ? true : undefined}
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (previewExpanded) setPreviewExpanded(false);
        else requestClose();
      }}
    >
      <div
        ref={cardRef}
        className={`modal-card bfs-modal ${dragOver ? 'drag-over' : ''} ${previewExpanded ? 'bfs-preview-expanded' : ''}`}
        role="dialog"
        // Stepped aside (hidden) it is not modal: the app's Ctrl+Z / Ctrl+Y must reach the drawing.
        aria-modal={hidden ? undefined : 'true'}
        aria-labelledby={titleId}
        data-testid="batch-file-studio"
        data-operation={operation.id}
        data-preview-expanded={previewExpanded ? 'true' : 'false'}
        tabIndex={-1}
        onKeyDown={onCardKeyDown}
        onDragEnter={onDragEnter}
        onDragOver={(e) => e.preventDefault()}
        onDragLeave={onDragLeave}
        onDrop={(e) => void onDrop(e)}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={operation.accept}
          data-testid="bfs-file-input"
          style={{ display: 'none' }}
          onChange={(e) => {
            onPickFiles(e.target.files, false);
            e.target.value = '';
          }}
        />
        <input
          ref={(el) => {
            folderInputRef.current = el;
            if (el) {
              el.setAttribute('webkitdirectory', '');
              el.setAttribute('directory', '');
            }
          }}
          type="file"
          multiple
          data-testid="bfs-folder-input"
          style={{ display: 'none' }}
          onChange={(e) => {
            onPickFiles(e.target.files, true);
            e.target.value = '';
          }}
        />

        {dragOver && (
          <div className="bfs-drop-overlay" aria-live="polite">
            <div className="bfs-drop-card">
              {trFmt("Drop {v0} files or a folder to add them", { v0: operation.acceptLabel }, lang)}
            </div>
          </div>
        )}

        <div className="modal-header bfs-header" onDoubleClick={studio.onDoubleClick}>
          <div className="bfs-title">
            <h3 id={titleId} style={{ margin: 0 }}>{operation.title}</h3>
            <span className="bfs-subtitle" data-testid="bfs-summary">
              {countFiles(summary.total)} · {summary.ready} {__tr("OK ·")} {summary.warning} {__tr("to check")} · {countErrors(summary.error)} ·{' '}
              <span
                data-testid="bfs-summary-reviewed"
                title={__tr("Files whose result you have opened in the preview. A file counts again when its result changes (for example after new settings). Files with an error have no result and are not counted.")}
              >
                {summary.reviewed}/{summary.reviewable} {__tr("reviewed")}
              </span>
              {processingCount > 0 ? ` · ${__tr("processing")} ${summary.total - processingCount}/${summary.total}…` : ''}
            </span>
          </div>
          <ContextFeedbackButton toolId={`batch:${operation.id}`} toolLabel={operation.title} />
          {studio.button}
          <button
            type="button"
            className="mini-btn"
            aria-label={__tr("Close")}
            title={__tr("Close (Esc)")}
            onClick={requestClose}
          >
            ✕
          </button>
        </div>

        {props.sourceNotice && <div role="status" className="file-action-notice warning">{props.sourceNotice}</div>}
        <div className="bfs-toolbar">
          <button type="button" className="mini-btn accent" data-testid="bfs-add-files" onClick={() => fileInputRef.current?.click()}>
            {__tr("+ Add Files…")}
          </button>
          <button type="button" className="mini-btn" data-testid="bfs-add-folder" onClick={() => folderInputRef.current?.click()}>
            {__tr("+ Add Folder…")}
          </button>
          <input
            type="search"
            className="bfs-search"
            placeholder={__tr("Search file, note, warning…")}
            aria-label={__tr("Search files")}
            data-testid="bfs-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="bfs-chips" role="group" aria-label={__tr("Filter")}>
            {filterChip('all', __tr("All"), summary.total)}
            {filterChip('warnings', __tr("To check"), summary.warning)}
            {filterChip('errors', __tr("Errors"), summary.error)}
            {filterChip('unreviewed', __tr("Not reviewed"), summary.reviewable - summary.reviewed)}
            {filterChip('noted', `${__tr("With note")} (${notedCount})`)}
            {filterChip('excluded', __tr("Excluded"), summary.total - summary.included)}
          </div>
          {operation.settingsPanel && (
            <button
              type="button"
              className={`mini-btn ${showSettings ? 'accent' : ''}`}
              aria-expanded={showSettings}
              data-testid="bfs-toggle-settings"
              onClick={() => setShowSettings((s) => !s)}
            >
              {__tr("Rules & Output")} {showSettings ? '▴' : '▾'}
            </button>
          )}
        </div>

        {operation.settingsPanel && showSettings && <div className="bfs-settings">{operation.settingsPanel}</div>}

        {banner && (
          <div className={`bfs-banner bfs-banner-${banner.kind}`} role="status" data-testid="bfs-banner">
            <span>{banner.text}</span>
            <button type="button" className="mini-btn" aria-label={__tr("Dismiss message")} onClick={() => setBanner(null)}>
              ✕
            </button>
          </div>
        )}

        <div className="bfs-body">
          <div className="bfs-list-pane">
            {operation.renderListTools?.(items, visible.length ? selected : null, { addSources })}
            {items.length === 0 ? (
              <div className="bfs-empty" data-testid="bfs-empty">
                {operation.emptyContent ? (
                  operation.emptyContent({ addSources })
                ) : (
                  <>
                    <div className="bfs-empty-title">{__tr("No files yet")}</div>
                    <div>
                      {__tr("Drop")} {operation.acceptLabel} {__tr("files or a whole folder here, or use the buttons below. 100+ files are fine — nothing is written until you press")} <b>{__tr("Save")}</b>.
                    </div>
                  </>
                )}
                {operation.emptyHint && <div className="bfs-dim" data-testid="bfs-empty-hint">{operation.emptyHint}</div>}
                <div className="bfs-empty-actions">
                  <button type="button" className="mini-btn accent" onClick={() => fileInputRef.current?.click()}>
                    {__tr("+ Add Files…")}
                  </button>
                  <button type="button" className="mini-btn" onClick={() => folderInputRef.current?.click()}>
                    {__tr("+ Add Folder…")}
                  </button>
                </div>
              </div>
            ) : (
              <div
                ref={listRef}
                className="bfs-table-wrap"
                tabIndex={0}
                role="grid"
                aria-label={__tr("Files")}
                aria-rowcount={visible.length}
                data-testid="bfs-list"
                onKeyDown={onListKeyDown}
              >
                <table className="bfs-table">
                  <thead>
                    <tr>
                      <th scope="col" className="bfs-th bfs-th-plain bfs-center" title={__tr("Include when saving")}>
                        {__tr("Save")}
                      </th>
                      {headerCell('#', '#', __tr("Original order"), 'right')}
                      {headerCell('file', __tr("File"))}
                      {headerCell('status', __tr('Status', 'batch'))}
                      {headerCell('note', __tr('Note', 'batch'))}
                      {headerCell('warnings', __tr("Warnings"))}
                      {operation.columns.map((c) =>
                        c.sortable === false ? (
                          <th key={c.id} scope="col" data-col={c.id} className={`bfs-th ${c.align ? `bfs-${c.align}` : ''}`} title={c.title}>
                            {c.header}
                          </th>
                        ) : (
                          headerCell(c.id, c.header, c.title, c.align)
                        ),
                      )}
                      <th scope="col" className="bfs-th" aria-label={__tr("Remove")} />
                    </tr>
                  </thead>
                  <tbody>
                    {tableRows}
                    {visible.length === 0 && (
                      <tr>
                        <td colSpan={8 + operation.columns.length} className="bfs-dim" style={{ padding: 16 }}>
                          {__tr("No files match the search/filter.")}{' '}
                          <button
                            type="button"
                            className="mini-btn"
                            onClick={() => {
                              setSearch('');
                              setFilter('all');
                            }}
                          >
                            {__tr("Show all")}
                          </button>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
            {operation.renderSidePanel && items.length > 0 && (
              <div className="bfs-side-panel" data-testid="bfs-side-panel">
                {operation.renderSidePanel(selected ?? null, selected ? itemApi(selected.id) : null)}
              </div>
            )}
            <div className="bfs-list-hint bfs-dim">
              {__tr("↑/↓ browse · Space = include/exclude · Enter = edit text / note · Del = remove · Esc = close")}
            </div>
          </div>

          <div ref={previewRef} className="bfs-preview-pane" data-testid="bfs-preview">
            <div className="bfs-preview-bar">
              <button type="button" className="mini-btn" data-testid="bfs-prev" disabled={selIdx <= 0} onClick={() => selIdx > 0 && pick(visible[selIdx - 1].id)}>
                {__tr("◀ Prev")}
              </button>
              <span className="bfs-preview-name" data-testid="bfs-preview-name" title={selected?.fileName}>
                {selected
                  ? selIdx >= 0
                    ? `${selIdx + 1}/${visible.length} · ${selected.fileName}`
                    : `${selected.fileName} ${__tr("(hidden by search/filter)")}`
                  : __tr("No file selected")}
              </span>
              <button
                type="button"
                className="mini-btn"
                data-testid="bfs-next"
                disabled={selIdx < 0 || selIdx >= visible.length - 1}
                onClick={() => selIdx >= 0 && selIdx < visible.length - 1 && pick(visible[selIdx + 1].id)}
              >
                {__tr("Next ▶")}
              </button>
              <div className="bfs-seg" role="group" aria-label={__tr("Compare mode")}>
                <button type="button" className={`bfs-seg-btn ${viewMode === 'side' ? 'active' : ''}`} aria-pressed={viewMode === 'side'} data-testid="bfs-view-side" onClick={() => setViewMode('side')}>
                  {__tr("Side by side")}
                </button>
                <button type="button" className={`bfs-seg-btn ${viewMode === 'slider' ? 'active' : ''}`} aria-pressed={viewMode === 'slider'} data-testid="bfs-view-slider" onClick={() => setViewMode('slider')}>
                  {__tr("Slider")}
                </button>
              </div>
              {zoomPanEnabled && canZoomSelected && (
                <div className="bfs-seg bfs-zoom-group" role="group" aria-label={__tr("Preview zoom controls")}>
                  <button
                    type="button"
                    className="bfs-seg-btn"
                    data-testid="bfs-zoom-out"
                    disabled={pvZoom <= 1.001}
                    title={__tr("Zoom out (−)")}
                    aria-label={__tr("Zoom out")}
                    onClick={() => zoomPreviewAt(1 / 1.4, 0, 0)}
                  >
                    −
                  </button>
                  <button
                    type="button"
                    className="bfs-seg-btn bfs-zoom-readout"
                    data-testid="bfs-zoom-reset"
                    title={__tr("Reset zoom and pan (0 / double-click)")}
                    onClick={resetPreviewZoom}
                  >
                    {Math.round(pvZoom * 100)}%
                  </button>
                  <button
                    type="button"
                    className="bfs-seg-btn"
                    data-testid="bfs-zoom-in"
                    disabled={pvZoom >= 49.9}
                    title={__tr("Zoom in (+ / scroll wheel)")}
                    aria-label={__tr("Zoom in")}
                    onClick={() => zoomPreviewAt(1.4, 0, 0)}
                  >
                    +
                  </button>
                </div>
              )}
              {zoomPanEnabled && (previewExpanded || canZoomSelected) && (
                <button
                  type="button"
                  className={`mini-btn ${previewExpanded ? 'accent' : ''}`}
                  data-testid="bfs-preview-expand"
                  aria-pressed={previewExpanded}
                  title={
                    previewExpanded
                      ? __tr("Exit full view (F / Esc)")
                      : __tr("Expand before/after to near-full browser (F)")
                  }
                  onClick={() => setPreviewExpanded((v) => !v)}
                >
                  <svg aria-hidden="true" width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6">
                    <path d={previewExpanded ? 'M1 6h5V1m4 0v5h5m0 4h-5v5m-4 0v-5H1' : 'M1 6V1h5m4 0h5v5m0 4v5h-5m-4 0H1v-5'} />
                  </svg>{' '}
                  {(previewExpanded ? __tr("⤡ Split") : __tr("⤢ Full")).replace(/[⤡⤢]/g, '').trim()}
                </button>
              )}
            </div>

            {!selected ? (
              <div className="bfs-preview-empty bfs-dim">{__tr("Select a file to see before / after.")}</div>
            ) : selected.status === 'queued' || selected.status === 'processing' ? (
              <div className="bfs-preview-empty bfs-dim" data-testid="bfs-processing">
                <div>{trFmt("Processing {v0}…", { v0: selected.fileName }, lang)}</div>
                {selected.status === 'processing' && runProgress?.id === selected.id && (
                  <div className="bfs-progress" data-testid="bfs-progress">
                    {runProgress.fraction !== undefined && (
                      <progress
                        className="bfs-progress-bar"
                        max={1}
                        value={runProgress.fraction}
                        aria-label={runProgress.text ?? __tr("processing")}
                      />
                    )}
                    {runProgress.text && <div className="bfs-progress-text">{runProgress.text}</div>}
                  </div>
                )}
                {selected.status === 'processing' && operation.stoppable && (
                  <div className="bfs-empty-actions">
                    <button type="button" className="mini-btn" data-testid="bfs-stop-processing" onClick={stopRun}>
                      {__tr("Abort")}
                    </button>
                  </div>
                )}
              </div>
            ) : selected.status === 'error' ? (
              <div className="bfs-preview-empty">
                <div className="bfs-err-text" data-testid="bfs-preview-error">
                  {selected.error ? shown(selected.error) : selected.error}
                </div>
                <div className="bfs-empty-actions">
                  <button type="button" className="mini-btn accent" onClick={retryErrors}>
                    {__tr("Retry failed files")}
                  </button>
                  <button type="button" className="mini-btn" onClick={() => removeItem(selected.id)}>
                    {__tr("Remove from list")}
                  </button>
                </div>
              </div>
            ) : viewMode === 'side' ? (
              <div className="bfs-compare-side">
                <figure className="bfs-fig" data-testid="bfs-before">
                  <figcaption>{__tr("Before")}</figcaption>
                  <div
                    ref={beforeCanvasRef}
                    className={`bfs-canvas ${zoomPanEnabled ? 'bfs-zoomable' : ''} ${zoomPanEnabled && pvZoom > 1.001 ? (pvPanning ? 'is-panning' : leftClickPlaces ? '' : 'can-pan') : ''}`}
                    data-zoom={zoomPanEnabled ? pvZoom.toFixed(2) : undefined}
                    onPointerDown={zoomPanEnabled ? onPreviewPointerDown : undefined}
                    onPointerMove={zoomPanEnabled ? onPreviewPointerMove : undefined}
                    onPointerUp={zoomPanEnabled ? onPreviewPointerUp : undefined}
                    onPointerCancel={zoomPanEnabled ? onPreviewPointerUp : undefined}
                    onDoubleClick={zoomPanEnabled ? onPreviewDoubleClick : undefined}
                  >
                    {operation.renderPreview(selected, 'before', itemApi(selected.id), previewViewport)}
                  </div>
                </figure>
                <figure className="bfs-fig" data-testid="bfs-after">
                  <figcaption>{__tr("After")}</figcaption>
                  <div
                    ref={afterCanvasRef}
                    className={`bfs-canvas ${zoomPanEnabled ? 'bfs-zoomable' : ''} ${zoomPanEnabled && pvZoom > 1.001 ? (pvPanning ? 'is-panning' : leftClickPlaces ? '' : 'can-pan') : ''}`}
                    data-zoom={zoomPanEnabled ? pvZoom.toFixed(2) : undefined}
                    onPointerDown={zoomPanEnabled ? onPreviewPointerDown : undefined}
                    onPointerMove={zoomPanEnabled ? onPreviewPointerMove : undefined}
                    onPointerUp={zoomPanEnabled ? onPreviewPointerUp : undefined}
                    onPointerCancel={zoomPanEnabled ? onPreviewPointerUp : undefined}
                    onDoubleClick={zoomPanEnabled ? onPreviewDoubleClick : undefined}
                  >
                    {operation.renderPreview(selected, 'after', itemApi(selected.id), previewViewport)}
                  </div>
                </figure>
              </div>
            ) : (
              <div className="bfs-compare-slider">
                <div
                  ref={sliderCanvasRef}
                  className={`bfs-canvas bfs-slider-stack ${zoomPanEnabled ? 'bfs-zoomable' : ''} ${zoomPanEnabled && pvZoom > 1.001 ? (pvPanning ? 'is-panning' : leftClickPlaces ? '' : 'can-pan') : ''}`}
                  data-zoom={zoomPanEnabled ? pvZoom.toFixed(2) : undefined}
                  onPointerDown={zoomPanEnabled ? onPreviewPointerDown : undefined}
                  onPointerMove={zoomPanEnabled ? onPreviewPointerMove : undefined}
                  onPointerUp={zoomPanEnabled ? onPreviewPointerUp : undefined}
                  onPointerCancel={zoomPanEnabled ? onPreviewPointerUp : undefined}
                  onDoubleClick={zoomPanEnabled ? onPreviewDoubleClick : undefined}
                >
                  <div className="bfs-layer" data-testid="bfs-before">
                    {operation.renderPreview(selected, 'before', itemApi(selected.id), previewViewport)}
                  </div>
                  <div className="bfs-layer bfs-layer-after" data-testid="bfs-after" style={{ clipPath: `inset(0 0 0 ${sliderPct}%)` }}>
                    {operation.renderPreview(selected, 'after', itemApi(selected.id), previewViewport)}
                  </div>
                  {zoomPanEnabled ? (
                    <div
                      className={`bfs-slider-line bfs-slider-line-interactive ${sliderDragging ? 'dragging' : ''}`}
                      style={{ left: `${sliderPct}%` }}
                      data-testid="bfs-slider-handle"
                      role="slider"
                      aria-label={__tr("Drag to compare before and after")}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(sliderPct)}
                      tabIndex={0}
                      onPointerDown={onSliderHandlePointerDown}
                      onPointerMove={onSliderHandlePointerMove}
                      onPointerUp={onSliderHandlePointerUp}
                      onPointerCancel={onSliderHandlePointerUp}
                      onDoubleClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => {
                        if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
                          e.preventDefault();
                          e.stopPropagation();
                          setSliderPct((p) => Math.max(0, +(p - 2).toFixed(1)));
                        } else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
                          e.preventDefault();
                          e.stopPropagation();
                          setSliderPct((p) => Math.min(100, +(p + 2).toFixed(1)));
                        } else if (e.key === 'PageDown') {
                          e.preventDefault();
                          e.stopPropagation();
                          setSliderPct((p) => Math.max(0, +(p - 10).toFixed(1)));
                        } else if (e.key === 'PageUp') {
                          e.preventDefault();
                          e.stopPropagation();
                          setSliderPct((p) => Math.min(100, +(p + 10).toFixed(1)));
                        } else if (e.key === 'Home') {
                          e.preventDefault();
                          e.stopPropagation();
                          setSliderPct(0);
                        } else if (e.key === 'End') {
                          e.preventDefault();
                          e.stopPropagation();
                          setSliderPct(100);
                        }
                      }}
                    >
                      <span className="bfs-slider-grip" aria-hidden="true">⇔</span>
                    </div>
                  ) : (
                    <div className="bfs-slider-line" style={{ left: `${sliderPct}%` }} aria-hidden="true" />
                  )}
                  <span className="bfs-slider-tag bfs-slider-tag-l">{__tr("Before")}</span>
                  <span className="bfs-slider-tag bfs-slider-tag-r">{__tr("After")}</span>
                  {zoomPanEnabled && (
                    <span className="bfs-zoom-hint" aria-hidden="true">
                      {leftClickPlaces
                        ? pvZoom > 1.001
                          ? trFmt("{v0}% · Click = place · Shift/mid-drag = pan · Wheel = zoom", { v0: Math.round(pvZoom * 100) }, lang)
                          : __tr("Click = place · Scroll wheel = zoom · Drag divider")
                        : pvZoom > 1.001
                          ? trFmt("{v0}% · Drag to pan · Wheel = zoom · Double-click = fit", { v0: Math.round(pvZoom * 100) }, lang)
                          : __tr("Scroll wheel = zoom · Double-click = zoom in · Drag divider")}
                    </span>
                  )}
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={0.5}
                  value={sliderPct}
                  aria-label={__tr("Before / after split")}
                  data-testid="bfs-slider"
                  onChange={(e) => setSliderPct(Number(e.target.value))}
                />
              </div>
            )}

            {selected && (selected.status === 'ready' || selected.status === 'warning') && (
              <div className="bfs-details">
                {operation.renderDetails?.(selected, itemApi(selected.id))}
                {extraWarnings.length > 0 && (
                  <ul className="bfs-warn-list" data-testid="bfs-warnings">
                    {extraWarnings.map((w, i) => (
                      <li key={i}>⚠ {shown(w)}</li>
                    ))}
                  </ul>
                )}
                {!selected.reviewed && (
                  <button type="button" className="mini-btn bfs-mark-reviewed" data-testid="bfs-mark-reviewed" onClick={() => pick(selected.id)}>
                    {__tr("Mark preview reviewed")}
                  </button>
                )}
              </div>
            )}

            {selected && rules.length > 0 && (
              <details className="bfs-overrides" open={Object.keys(selected.overrides).length > 0 || undefined}>
                <summary>
                  {__tr("Exceptions for this file")}
                  {Object.keys(selected.overrides).length > 0 ? ` (${Object.keys(selected.overrides).length})` : ''}
                </summary>
                <div className="bfs-override-grid">
                  {rules.filter((r) => r.visibleFor?.(selected) ?? true).map((r) => {
                    const ov = selected.overrides[r.id];
                    const effective = ov ?? r.defaultOn;
                    return (
                      <label key={r.id} className={`bfs-override ${ov !== undefined ? 'overridden' : ''}`} title={r.description}>
                        <input
                          type="checkbox"
                          data-testid={`bfs-override-${r.id}`}
                          checked={effective}
                          onChange={(e) => setOverride(selected, r.id, e.target.checked === r.defaultOn ? undefined : e.target.checked)}
                        />
                        {shown(__tr(r.label))}
                        {ov !== undefined && <span className="bfs-dim">{__tr(" (this file only)")}</span>}
                      </label>
                    );
                  })}
                </div>
              </details>
            )}
          </div>
        </div>

        {overwritePrompt && (
          <div className="bfs-banner bfs-banner-warn" role="alertdialog" data-testid="bfs-overwrite-prompt">
            <span>
              {overwritePromptText(overwritePrompt.existing.length, overwritePrompt.dir.name, overwritePrompt.existing.slice(0, 3).join(', '), lang)}
            </span>
            <button
              type="button"
              className="mini-btn accent"
              data-testid="bfs-overwrite-confirm"
              onClick={() => void confirmOverwrite()}
            >
              {trFmt("Overwrite {v0}", { v0: overwritePrompt.existing.length }, lang)}
            </button>
            <button
              type="button"
              className="mini-btn"
              onClick={() => {
                setOverwritePrompt(null);
                setNaming((n) => ({ ...n, mode: 'suffix', suffix: n.suffix || operation.defaultSuffix }));
                setBanner({
                  kind: 'info',
                  text: __tr("Nothing written. Use a suffix or pick an empty folder, then Save again."),
                });
              }}
            >
              {__tr("Cancel")}
            </button>
          </div>
        )}

        {confirmClose && (
          <div className="bfs-banner bfs-banner-warn" role="alertdialog" data-testid="bfs-confirm-close">
            <span>
              {saving
                ? operation.downloadOnly
                  ? __tr("Closing cancels the pending download.")
                  : __tr("A save is still running — closing stops it (files already written stay in the folder).")
                : outputUnsaved
                  ? unsavedCloseText('output', unsavedOutputCount, itemVerb, lang)
                  : unsavedCloseText('notes', notedCount, itemVerb, lang)}{' '}
              {__tr("Close anyway?")}
            </span>
            <button type="button" className="mini-btn" data-testid="bfs-confirm-discard" onClick={onClose}>
              {__tr("Discard & Close")}
            </button>
            <button type="button" className="mini-btn accent" onClick={() => setConfirmClose(false)}>
              {__tr("Keep working")}
            </button>
          </div>
        )}

        {skippedBeforeSave.length > 0 && processingCount === 0 && (
          <div className="bfs-banner bfs-banner-warn" role="status" data-testid="bfs-skipped-preview">
            <span>⚠ {skippedBeforeSaveText(skippedBeforeSave, lang)}</span>
            <button type="button" className="mini-btn" data-testid="bfs-jump-skipped" onClick={jumpToFirstSkipped}>
              {batchText(BATCH_SAVE_TEXT.showFirstSkipped, lang)}
            </button>
          </div>
        )}

        <div className="modal-footer bfs-footer">
          <div className="bfs-save-opts">
            {operation.downloadOnly ? (
              <span data-testid="bfs-download-mode">
                {operation.directSingleFileDownload && summary.saveable === 1 && !includeReport
                  ? trFmt("Direct file ({v0})", { v0: operation.outputExt.replace(/^\./, '').toUpperCase() }, lang)
                  : __tr("ZIP · Extract to a separate folder")}
              </span>
            ) : (
              <label>
                {__tr("Save to")}{' '}
                <select data-testid="bfs-save-target" value={saveTarget} onChange={(e) => setSaveTarget(e.target.value as SaveTarget)}>
                  <option value="zip">{__tr("ZIP download")}</option>
                  {supportsDirectoryPicker() && <option value="folder">{__tr("Folder…")}</option>}
                </select>
              </label>
            )}
            <label>
              {__tr("Name")}{' '}
              <select
                data-testid="bfs-naming-mode"
                value={naming.mode}
                onChange={(e) => setNaming((n) => ({ ...n, mode: e.target.value as BatchOutputNaming['mode'] }))}
              >
                <option value="suffix">{__tr("original + suffix")}</option>
                <option value="same">{__tr("same as original")}</option>
              </select>
            </label>
            {naming.mode === 'suffix' && (
              <input
                type="text"
                className="bfs-suffix"
                aria-label={__tr("File name suffix")}
                data-testid="bfs-suffix"
                value={naming.suffix}
                onChange={(e) => setNaming((n) => ({ ...n, suffix: e.target.value }))}
              />
            )}
            <label className="bfs-inline-check">
              <input type="checkbox" data-testid="bfs-include-report" checked={includeReport} onChange={(e) => setIncludeReport(e.target.checked)} />
              <span>{batchText(BATCH_SAVE_TEXT.report, lang)}</span>
            </label>
            <button type="button" className="mini-btn" data-testid="bfs-report-csv" disabled={items.length === 0} onClick={() => downloadReport('csv')}>
              CSV
            </button>
            <button type="button" className="mini-btn" data-testid="bfs-report-json" disabled={items.length === 0} onClick={() => downloadReport('json')}>
              JSON
            </button>
          </div>
          <div className="bfs-footer-actions">
            {operation.saveHint && (
              <span className="bfs-dim bfs-save-hint" data-testid="bfs-save-hint">
                {operation.saveHint}
              </span>
            )}
            {unreviewedSaveable > 0 && processingCount === 0 && (
              <span className="bfs-dim" data-testid="bfs-unreviewed-note" title={__tr("Files you have not opened in the preview yet")}>
                {unreviewedSaveable} {__tr("not reviewed")}
              </span>
            )}
            <button type="button" className="btn-secondary" data-testid="bfs-footer-add" onClick={() => fileInputRef.current?.click()}>
              {__tr("+ Add Files…")}
            </button>
            {applyAllowedForSelected && applyAction && applyAction.footerButton !== false && (
              <button
                type="button"
                className="btn-secondary"
                data-testid="bfs-apply-drawing"
                disabled={!canApplySelected}
                title={
                  canApplySelected
                    ? selected?.source.kind === 'file'
                      ? __tr("Add this file's result to the open drawing (one Undo step)")
                      : __tr("Apply to the open drawing (one Undo step)")
                    : selected && applyAction.oneShot !== false && applied.has(selected.id)
                      ? __tr("Already applied to the drawing — reopen the tool to clean the drawing again")
                      : selected && blockedReason(selected)
                        ? `${__tr("Cannot apply")}: ${blockedReason(selected)}`
                        : __tr("Wait until the drawing is processed — or nothing to change")
                }
                onClick={applySelected}
              >
                {applyAction.label}
              </button>
            )}
            <button type="button" className="btn-secondary" onClick={requestClose}>
              {__tr("Close")}
            </button>
            <button
              type="button"
              className="btn-primary"
              data-testid="bfs-save"
              disabled={saving || summary.saveable === 0 || processingCount > 0 || notesPending > 0}
              title={
                processingCount > 0 || notesPending > 0
                  ? __tr("Wait until all files are processed")
                  : summary.saveable === 0
                    ? items.length === 0
                      ? __tr("Add files first")
                      : items.every((it) => isSaveExcluded(it))
                        ? inPlaceText('tooltip', applyAction?.label ?? __tr("Apply"), operation.acceptLabel, lang)
                        : __tr("Nothing can be saved yet — check the rows under “To check” / “Errors”")
                    : writeFilesTitle(summary.saveable, itemVerb, lang)
              }
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                savePressAtRef.current = performance.now();
                saveIntentRef.current = { at: savePressAtRef.current, armed: false };
              }}
              onClick={() => {
                // The click came before the files were queued again for a setting that just changed: save when ready.
                if (firstConfig.current !== opRef.current.configKey || processingCount > 0) {
                  saveIntentRef.current = { at: performance.now(), armed: true };
                  return;
                }
                saveIntentRef.current = null;
                void handleSave();
              }}
            >
              {saving ? (__tr("Saving…")) : trFmt("Save {v0}", { v0: countFiles(summary.saveable) }, lang)}
              {!saving && operation.directSingleFileDownload === 'default' && summary.saveable === 1 && includeReport && ' (ZIP)'}
            </button>
          </div>
        </div>
      </div>
    </div>
    </>
  );
}
