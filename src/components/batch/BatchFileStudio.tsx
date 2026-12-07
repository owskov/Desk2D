/**
 * BatchFileStudio — Desk2D's one shared batch-file UI (list · free-text note · before/after ·
 * per-file overrides · Save + report). An *operation* (laser cleanup, engrave filename, …) only
 * supplies columns, a preview renderer, optional rule toggles and a `buildOutput` function.
 *
 * API documentation: `src/components/batch/README.md`. Pure model: `src/libs/batch/batchModel.ts`.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createZipArchive } from '@export/index';
import {
  appendBatchSources,
  baseBatchReportRow,
  batchItemMatchesFilter,
  buildBatchCsv,
  buildBatchOutputFileName,
  formatBatchBytes,
  nextBatchIndex,
  sortBatchItems,
  summarizeBatch,
  uniquifyBatchFileNames,
  type BatchItem,
  type BatchOutputNaming,
  type BatchSortValue,
  type BatchSource,
  type BatchStatusFilter,
} from '../../libs/batch/batchModel';

export interface BatchColumn<R> {
  id: string;
  header: string;
  title?: string;
  align?: 'left' | 'right' | 'center';
  width?: number | string;
  /** Value used for sorting (and for rendering when `render` is absent). */
  value: (item: BatchItem<R>) => BatchSortValue;
  render?: (item: BatchItem<R>) => React.ReactNode;
  /**
   * Makes the cell an inline text input. It shows `item.fields[id]` when the user typed something,
   * otherwise `value(item)` (e.g. the template result). Typing stores `fields[id]` and re-processes the
   * item; the ↺ button clears the per-file value again. ↑/↓ move between rows like the note column.
   */
  editable?: { placeholder?: string; ariaLabel?: string; maxLength?: number };
}

/** Callbacks handed to `renderPreview` / `renderDetails` so an operation can edit one item (e.g. drag to place). */
export interface BatchItemApi {
  /** Merge per-file fields (`undefined` deletes a key) and re-process the item. */
  /**
   * `opts.quiet`: a refresh that is not a user edit (e.g. the open drawing changed) — the row is re-processed
   * but the studio is not marked as having unsaved edits.
   */
  setFields: (patch: Record<string, string | undefined>, opts?: { quiet?: boolean }) => void;
  /** Number of rows currently in the studio. */
  itemCount: number;
}

export interface BatchRuleToggle {
  id: string;
  label: string;
  description?: string;
  /** Whether the rule is on in the current global profile. */
  defaultOn: boolean;
}

export interface BatchProcessResult<R> {
  result?: R;
  warnings?: string[];
  error?: string;
}

export interface BatchSaveFile {
  fileName: string;
  bytes: Uint8Array;
  mimeType?: string;
}

export interface BatchOperation<R> {
  /** Short id, used in report/zip names (e.g. `laser-clean`). */
  id: string;
  title: string;
  subtitle?: string;
  /** `<input accept>` list, e.g. `.dxf,.dwg`. */
  accept: string;
  acceptLabel: string;
  /** Output extension incl. dot (`.dxf`). */
  outputExt: string;
  /** Default file-name suffix (`_laser`). */
  defaultSuffix: string;
  /** Optional rules the user may force on/off per file (exceptions). */
  rules?: readonly BatchRuleToggle[];
  /** Any change re-processes every item (e.g. a JSON of the active profile). */
  configKey: string;
  process: (item: BatchItem<R>) => Promise<BatchProcessResult<R>>;
  columns: readonly BatchColumn<R>[];
  renderPreview: (item: BatchItem<R>, side: 'before' | 'after', api: BatchItemApi) => React.ReactNode;
  /** Extra per-item details under the preview (e.g. removed objects per category). */
  renderDetails?: (item: BatchItem<R>, api: BatchItemApi) => React.ReactNode;
  buildOutput: (item: BatchItem<R>) => BatchSaveFile | null;
  /**
   * Optional: return a short reason when a processed item must NOT be saved (e.g. "text does not fit").
   * Blocked items are left out of the Save count and named in the banner after Save.
   */
  saveBlocker?: (item: BatchItem<R>) => string | null;
  /**
   * `false` keeps `custom` sources (e.g. the open drawing) out of batch Save — they are changed in place
   * with `applyToDrawing` instead and get a "use Apply" hint. Default `true`.
   */
  saveCustomSources?: boolean;
  reportFields?: (item: BatchItem<R>) => Record<string, string | number>;
  /** Extra metadata in the JSON report (profile, output settings…). */
  reportMeta?: () => Record<string, unknown>;
  /** Operation settings (profile picker, output options) shown in a collapsible panel. */
  settingsPanel?: React.ReactNode;
  /** Optional in-drawing action for `custom` sources (e.g. "Apply to drawing" with Undo). */
  applyToDrawing?: {
    label: string;
    canApply: (item: BatchItem<R>) => boolean;
    /** `ctx.itemCount` = rows in the studio (e.g. close the studio when the drawing is the only row). */
    apply: (item: BatchItem<R>, ctx: { itemCount: number }) => void;
  };
}

export interface BatchFileStudioProps<R> {
  operation: BatchOperation<R>;
  initialSources?: readonly BatchSource[];
  onClose: () => void;
  onDownload: (blob: Blob, fileName: string) => void;
  onLog?: (msg: string) => void;
  /**
   * Park the studio without unmounting it (e.g. while the user places something on the canvas): it is not
   * shown, keeps all rows/edits and ignores Esc until shown again.
   */
  hidden?: boolean;
}

interface BrowserFileHandle {
  createWritable(): Promise<{ write(data: Blob | Uint8Array | string): Promise<void>; close(): Promise<void> }>;
}
interface BrowserDirHandle {
  name?: string;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<BrowserFileHandle>;
}

type SaveTarget = 'zip' | 'folder';
type ViewMode = 'side' | 'slider';

const STATUS_LABEL: Record<string, string> = {
  queued: 'Queued',
  processing: 'Working…',
  ready: 'OK',
  warning: 'Check',
  error: 'Error',
};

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

export function BatchFileStudio<R>(props: BatchFileStudioProps<R>): React.ReactElement {
  const { operation, onClose, onDownload, onLog } = props;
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
  const [saveTarget, setSaveTarget] = useState<SaveTarget>('zip');
  const [naming, setNaming] = useState<BatchOutputNaming>({ mode: 'suffix', suffix: operation.defaultSuffix, ext: operation.outputExt });
  const [includeReport, setIncludeReport] = useState(true);
  const [banner, setBanner] = useState<{ kind: 'info' | 'ok' | 'warn' | 'error'; text: string } | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [overwritePrompt, setOverwritePrompt] = useState<{
    dir: BrowserDirHandle;
    files: BatchSaveFile[];
    itemIds: string[];
    failed: string[];
    existing: string[];
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [showSettings, setShowSettings] = useState(true);
  const [lastSaveRev, setLastSaveRev] = useState(0);
  const [editRev, setEditRev] = useState(0);

  const cardRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const busyRef = useRef(false);
  const revRef = useRef(new Map<string, number>());
  const dragDepth = useRef(0);
  const opRef = useRef(operation);
  opRef.current = operation;

  const rules = operation.rules ?? [];

  // ---- processing queue (one item at a time, yields to the UI between items) ----
  const bumpRev = (id: string) => revRef.current.set(id, (revRef.current.get(id) ?? 0) + 1);

  useEffect(() => {
    if (busyRef.current) return;
    const next = items.find((it) => it.status === 'queued');
    if (!next) return;
    busyRef.current = true;
    const rev = revRef.current.get(next.id) ?? 0;
    setItems((prev) => prev.map((it) => (it.id === next.id ? { ...it, status: 'processing' } : it)));
    const run = async () => {
      await new Promise((r) => setTimeout(r, 0));
      let outcome: BatchProcessResult<R>;
      try {
        outcome = await opRef.current.process(next);
      } catch (err) {
        outcome = { error: err instanceof Error ? err.message : String(err) };
      }
      busyRef.current = false;
      setItems((prev) =>
        prev.map((it) => {
          if (it.id !== next.id) return it;
          if ((revRef.current.get(it.id) ?? 0) !== rev) return { ...it, status: 'queued' };
          const warnings = outcome.warnings ?? [];
          return {
            ...it,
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
  useEffect(() => {
    if (firstConfig.current === operation.configKey) return;
    firstConfig.current = operation.configKey;
    setItems((prev) =>
      prev.map((it) => {
        bumpRev(it.id);
        return { ...it, status: 'queued' };
      }),
    );
    setEditRev((r) => r + 1);
  }, [operation.configKey]);

  // ---- derived list ----
  const columnById = useMemo(() => {
    const m = new Map<string, BatchColumn<R>>();
    for (const c of operation.columns) m.set(c.id, c);
    return m;
  }, [operation.columns]);

  const orderIndex = useMemo(() => new Map(items.map((it, i) => [it.id, i + 1])), [items]);

  const visible = useMemo(() => {
    const filtered = items.filter((it) => batchItemMatchesFilter(it, filter, search));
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
  }, [items, filter, search, sortKey, sortDir, columnById, orderIndex]);

  const selected = useMemo(() => items.find((it) => it.id === selectedId) ?? null, [items, selectedId]);
  const isSaveExcluded = useCallback(
    (it: BatchItem<R>) => opRef.current.saveCustomSources === false && it.source.kind === 'custom',
    [],
  );
  const isBlocked = useCallback(
    (it: BatchItem<R>) => isSaveExcluded(it) || Boolean(opRef.current.saveBlocker?.(it)),
    [isSaveExcluded],
  );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const summary = useMemo(() => summarizeBatch(items, isBlocked), [items, isBlocked, operation.configKey]);
  const unsaved = summary.saveable > 0 && editRev > lastSaveRev;

  // Auto-select the first visible row; keep selection valid while filtering.
  useEffect(() => {
    if (visible.length === 0) return;
    if (!selectedId || !visible.some((v) => v.id === selectedId)) setSelectedId(visible[0].id);
  }, [visible, selectedId]);

  // Mark the selected item as reviewed once its preview is visible.
  useEffect(() => {
    if (!selected || selected.reviewed) return;
    if (selected.status !== 'ready' && selected.status !== 'warning') return;
    setItems((prev) => prev.map((it) => (it.id === selected.id ? { ...it, reviewed: true } : it)));
  }, [selected]);

  // Keep the selected row scrolled into view.
  useEffect(() => {
    if (!selectedId) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-row-id="${selectedId}"]`);
    row?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedId]);

  useEffect(() => {
    cardRef.current?.focus();
  }, []);

  // ---- adding files ----
  const addSources = useCallback(
    (sources: BatchSource[]) => {
      if (sources.length === 0) return;
      const res = appendBatchSources(itemsRef.current, sources, opRef.current.accept);
      setItems(res.items);
      setEditRev((r) => r + 1);
      const parts: string[] = [];
      if (res.added.length > 0) parts.push(`Added ${res.added.length} file(s).`);
      if (res.skippedDuplicate.length > 0) parts.push(`${res.skippedDuplicate.length} already in the list.`);
      if (res.skippedUnsupported.length > 0)
        parts.push(`${res.skippedUnsupported.length} skipped (not ${opRef.current.acceptLabel}): ${res.skippedUnsupported.slice(0, 3).join(', ')}${res.skippedUnsupported.length > 3 ? '…' : ''}.`);
      setBanner({ kind: res.added.length > 0 ? 'info' : 'warn', text: parts.join(' ') || 'No files added.' });
      if (res.added.length > 0 && !selectedId) setSelectedId(res.added[0].id);
    },
    [selectedId],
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
    if (reprocess) bumpRev(id);
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch, ...(reprocess ? { status: 'queued' as const } : {}) } : it)));
    setEditRev((r) => r + 1);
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
        return { ...it, fields, status: 'queued' as const };
      }),
    );
    if (!opts?.quiet) setEditRev((r) => r + 1);
  };
  const itemApi = (id: string): BatchItemApi => ({ setFields: (patch, opts) => setFields(id, patch, opts), itemCount: items.length });

  const setOverride = (item: BatchItem<R>, ruleId: string, value: boolean | undefined) => {
    const next = { ...item.overrides };
    if (value === undefined) delete next[ruleId];
    else next[ruleId] = value;
    patchItem(item.id, { overrides: next }, true);
  };

  const removeItem = (id: string) => {
    const idx = visible.findIndex((v) => v.id === id);
    setItems((prev) => prev.filter((it) => it.id !== id));
    const nextSel = visible[idx + 1] ?? visible[idx - 1] ?? null;
    setSelectedId(nextSel ? nextSel.id : null);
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
  };

  // ---- report + save ----
  const buildReportRows = useCallback(
    (list: readonly BatchItem<R>[]) =>
      list.map((it) => ({ ...baseBatchReportRow(it), ...(opRef.current.reportFields?.(it) ?? {}) })),
    [],
  );

  const reportBase = `${operation.id}-report`;
  const buildReports = (list: readonly BatchItem<R>[]) => {
    const rows = buildReportRows(list);
    const csv = buildBatchCsv(rows);
    const json = JSON.stringify(
      {
        operation: operation.id,
        title: operation.title,
        createdAt: new Date().toISOString(),
        ...(operation.reportMeta?.() ?? {}),
        summary: summarizeBatch(list, isBlocked),
        items: rows,
      },
      null,
      2,
    );
    return { csv, json };
  };

  const blockedReason = (it: BatchItem<R>): string | null =>
    it.result && (it.status === 'ready' || it.status === 'warning') ? (operation.saveBlocker?.(it) ?? null) : null;

  const collectOutputs = (): { files: BatchSaveFile[]; itemIds: string[]; failed: string[] } => {
    const processed = items.filter((it) => it.include && (it.status === 'ready' || it.status === 'warning') && !isSaveExcluded(it));
    const failed: string[] = [];
    const saveable = processed.filter((it) => {
      const reason = operation.saveBlocker?.(it);
      if (reason) failed.push(`${it.fileName} (${reason})`);
      return !reason;
    });
    const names = uniquifyBatchFileNames(saveable.map((it) => buildBatchOutputFileName(it.fileName, naming)));
    const files: BatchSaveFile[] = [];
    const itemIds: string[] = [];
    saveable.forEach((it, i) => {
      try {
        const out = operation.buildOutput(it);
        if (!out) {
          failed.push(it.fileName);
          return;
        }
        files.push({ ...out, fileName: names[i] });
        itemIds.push(it.id);
      } catch (err) {
        failed.push(`${it.fileName} (${err instanceof Error ? err.message : String(err)})`);
      }
    });
    return { files, itemIds, failed };
  };

  const markSaved = (itemIds: string[], files: BatchSaveFile[]) => {
    const byId = new Map(itemIds.map((id, i) => [id, files[i].fileName]));
    setItems((prev) => prev.map((it) => (byId.has(it.id) ? { ...it, savedAs: byId.get(it.id) } : it)));
    setLastSaveRev(editRev);
  };

  const writeToFolder = async (dir: BrowserDirHandle, files: BatchSaveFile[], itemIds: string[], failed: string[]) => {
    let written = 0;
    for (const f of files) {
      const fh = await dir.getFileHandle(f.fileName, { create: true });
      const w = await fh.createWritable();
      await w.write(new Blob([f.bytes as unknown as BlobPart], { type: f.mimeType ?? 'application/octet-stream' }));
      await w.close();
      written += 1;
    }
    if (includeReport) {
      const savedItems = items.map((it) => {
        const idx = itemIds.indexOf(it.id);
        return { ...it, savedAs: idx >= 0 ? files[idx].fileName : undefined }; // the report describes THIS save only
      });
      const { csv, json } = buildReports(savedItems);
      for (const [name, data] of [[`${reportBase}.csv`, csv], [`${reportBase}.json`, json]] as const) {
        const fh = await dir.getFileHandle(name, { create: true });
        const w = await fh.createWritable();
        await w.write(data);
        await w.close();
      }
    }
    markSaved(itemIds, files);
    const msg = `Saved ${written} file(s) to folder "${dir.name ?? 'selected folder'}"${includeReport ? ' + report (CSV/JSON)' : ''}.`;
    setBanner({ kind: failed.length > 0 ? 'warn' : 'ok', text: failed.length > 0 ? `${msg} Not saved: ${failed.join(', ')}` : msg });
    onLog?.(`${operation.title}: ${msg}`);
  };

  const handleSave = async () => {
    if (saving) return;
    const { files, itemIds, failed } = collectOutputs();
    if (files.length === 0) {
      setBanner({
        kind: 'warn',
        text:
          items.length === 0
            ? `Nothing to save yet — click “+ Add Files…” or drop ${operation.acceptLabel} files here.`
            : items.every((it) => isSaveExcluded(it))
              ? `The open drawing is changed in place with “${operation.applyToDrawing?.label ?? 'Apply'}” (one Undo step). Add ${operation.acceptLabel} files for a batch Save.`
              : failed.length > 0
              ? `Nothing to save — ${failed.slice(0, 3).join('; ')}${failed.length > 3 ? ` (+${failed.length - 3} more)` : ''}. Fix those rows (filter “To check”) first.`
              : 'Nothing to save — every file is excluded, still processing or failed. Tick “Save” on a row or fix the errors first.',
      });
      return;
    }
    setSaving(true);
    try {
      if (saveTarget === 'folder' && supportsDirectoryPicker()) {
        let dir: BrowserDirHandle;
        try {
          dir = await (window as unknown as { showDirectoryPicker: (o: unknown) => Promise<BrowserDirHandle> }).showDirectoryPicker({ mode: 'readwrite' });
        } catch {
          setBanner({ kind: 'info', text: 'Folder selection cancelled — nothing was written.' });
          return;
        }
        const existing: string[] = [];
        for (const f of files) {
          try {
            await dir.getFileHandle(f.fileName);
            existing.push(f.fileName);
          } catch {
            /* does not exist */
          }
        }
        if (existing.length > 0) {
          setOverwritePrompt({ dir, files, itemIds, failed, existing });
          return;
        }
        await writeToFolder(dir, files, itemIds, failed);
      } else {
        const savedItems = items.map((it) => {
          const idx = itemIds.indexOf(it.id);
          return { ...it, savedAs: idx >= 0 ? files[idx].fileName : undefined }; // the report describes THIS save only
        });
        const zipEntries: Array<{ name: string; data: Uint8Array | string }> = files.map((f) => ({ name: f.fileName, data: f.bytes }));
        if (includeReport) {
          const { csv, json } = buildReports(savedItems);
          zipEntries.push({ name: `${reportBase}.csv`, data: csv }, { name: `${reportBase}.json`, data: json });
        }
        const zip = createZipArchive(zipEntries);
        const zipName = `${operation.id}-${files.length}-files.zip`;
        onDownload(new Blob([zip as unknown as BlobPart], { type: 'application/zip' }), zipName);
        markSaved(itemIds, files);
        const msg = `Saved ${files.length} file(s) to ${zipName}${includeReport ? ' (incl. report CSV/JSON)' : ''}. Originals were not changed.`;
        setBanner({ kind: failed.length > 0 ? 'warn' : 'ok', text: failed.length > 0 ? `${msg} Not saved: ${failed.join(', ')}` : msg });
        onLog?.(`${operation.title}: ${msg}`);
      }
    } catch (err) {
      setBanner({ kind: 'error', text: `Save failed: ${err instanceof Error ? err.message : String(err)}. Try “ZIP download” instead.` });
    } finally {
      setSaving(false);
    }
  };

  const downloadReport = (kind: 'csv' | 'json') => {
    const { csv, json } = buildReports(items);
    onDownload(
      new Blob([kind === 'csv' ? csv : json], { type: kind === 'csv' ? 'text/csv' : 'application/json' }),
      `${reportBase}.${kind}`,
    );
  };

  // ---- close / keyboard ----
  const requestClose = useCallback(() => {
    if (unsaved && !confirmClose) {
      setConfirmClose(true);
      return;
    }
    onClose();
  }, [unsaved, confirmClose, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || props.hidden) return;
      const t = e.target as HTMLElement | null;
      if (t && t.tagName === 'INPUT' && (t as HTMLInputElement).type === 'search' && (t as HTMLInputElement).value) return;
      e.preventDefault();
      e.stopPropagation();
      if (overwritePrompt) {
        setOverwritePrompt(null);
        return;
      }
      requestClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [requestClose, overwritePrompt, props.hidden]);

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
        setSelectedId(visible[ni].id);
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

  const processingCount = summary.pending;
  const selIdx = selected ? visible.findIndex((v) => v.id === selected.id) : -1;
  const applyAction = operation.applyToDrawing;
  const canApplySelected = Boolean(selected && applyAction && selected.source.kind === 'custom' && applyAction.canApply(selected));

  const headerCell = (key: string, label: string, title?: string, align?: string) => (
    <th
      key={key}
      scope="col"
      className={`bfs-th ${align ? `bfs-${align}` : ''}`}
      aria-sort={sortKey === key ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
    >
      <button type="button" className="bfs-sort-btn" data-testid={`bfs-sort-${key}`} title={title ?? `Sort by ${label}`} onClick={() => toggleSort(key)}>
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

  return (
    <div
      className="modal-backdrop bfs-backdrop"
      style={props.hidden ? { display: 'none' } : undefined}
      aria-hidden={props.hidden ? true : undefined}
      onMouseDown={(e) => e.target === e.currentTarget && requestClose()}>
      <div
        ref={cardRef}
        className={`modal-card bfs-modal ${dragOver ? 'drag-over' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={operation.title}
        data-testid="batch-file-studio"
        data-operation={operation.id}
        tabIndex={-1}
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
            <div className="bfs-drop-card">Drop {operation.acceptLabel} files or a folder to add them</div>
          </div>
        )}

        <div className="modal-header bfs-header">
          <div className="bfs-title">
            <h3 style={{ margin: 0 }}>{operation.title}</h3>
            <span className="bfs-subtitle" data-testid="bfs-summary">
              {summary.total} file(s) · {summary.ready} OK · {summary.warning} to check · {summary.error} error(s) · {summary.reviewed}/{summary.total} reviewed
              {processingCount > 0 ? ` · processing ${summary.total - processingCount}/${summary.total}…` : ''}
            </span>
          </div>
          <button type="button" className="mini-btn" aria-label="Close" title="Close (Esc)" onClick={requestClose}>
            ✕
          </button>
        </div>

        <div className="bfs-toolbar">
          <button type="button" className="mini-btn accent" data-testid="bfs-add-files" onClick={() => fileInputRef.current?.click()}>
            + Add Files…
          </button>
          <button type="button" className="mini-btn" data-testid="bfs-add-folder" onClick={() => folderInputRef.current?.click()}>
            + Add Folder…
          </button>
          <input
            type="search"
            className="bfs-search"
            placeholder="Search file, note, warning…"
            aria-label="Search files"
            data-testid="bfs-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="bfs-chips" role="group" aria-label="Filter">
            {filterChip('all', 'All', summary.total)}
            {filterChip('warnings', 'To check', summary.warning)}
            {filterChip('errors', 'Errors', summary.error)}
            {filterChip('unreviewed', 'Not reviewed', summary.total - summary.reviewed)}
            {filterChip('noted', 'With note')}
            {filterChip('excluded', 'Excluded', summary.total - summary.included)}
          </div>
          {operation.settingsPanel && (
            <button
              type="button"
              className={`mini-btn ${showSettings ? 'accent' : ''}`}
              aria-expanded={showSettings}
              data-testid="bfs-toggle-settings"
              onClick={() => setShowSettings((s) => !s)}
            >
              Rules & Output {showSettings ? '▴' : '▾'}
            </button>
          )}
        </div>

        {operation.settingsPanel && showSettings && <div className="bfs-settings">{operation.settingsPanel}</div>}

        {banner && (
          <div className={`bfs-banner bfs-banner-${banner.kind}`} role="status" data-testid="bfs-banner">
            <span>{banner.text}</span>
            <button type="button" className="mini-btn" aria-label="Dismiss message" onClick={() => setBanner(null)}>
              ✕
            </button>
          </div>
        )}

        <div className="bfs-body">
          <div className="bfs-list-pane">
            {items.length === 0 ? (
              <div className="bfs-empty" data-testid="bfs-empty">
                <div className="bfs-empty-title">No files yet</div>
                <div>
                  Drop {operation.acceptLabel} files or a whole folder here, or use the buttons below. 100+ files are fine — nothing is
                  written until you press <b>Save</b>.
                </div>
                <div className="bfs-empty-actions">
                  <button type="button" className="mini-btn accent" onClick={() => fileInputRef.current?.click()}>
                    + Add Files…
                  </button>
                  <button type="button" className="mini-btn" onClick={() => folderInputRef.current?.click()}>
                    + Add Folder…
                  </button>
                </div>
              </div>
            ) : (
              <div
                ref={listRef}
                className="bfs-table-wrap"
                tabIndex={0}
                role="grid"
                aria-label="Files"
                aria-rowcount={visible.length}
                data-testid="bfs-list"
                onKeyDown={onListKeyDown}
              >
                <table className="bfs-table">
                  <thead>
                    <tr>
                      <th scope="col" className="bfs-th bfs-center" title="Include when saving">
                        Save
                      </th>
                      {headerCell('#', '#', 'Original order', 'right')}
                      {headerCell('file', 'File')}
                      {headerCell('status', 'Status')}
                      {operation.columns.map((c) => headerCell(c.id, c.header, c.title, c.align))}
                      {headerCell('warnings', 'Warnings')}
                      {headerCell('note', 'Note')}
                      <th scope="col" className="bfs-th" aria-label="Remove" />
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((it) => {
                      const isSel = it.id === selectedId;
                      return (
                        <tr
                          key={it.id}
                          data-row-id={it.id}
                          data-testid="bfs-row"
                          data-file={it.fileName}
                          data-status={it.status}
                          aria-selected={isSel}
                          className={`bfs-row ${isSel ? 'selected' : ''} ${it.include ? '' : 'excluded'} bfs-status-${it.status}`}
                          onMouseDown={() => setSelectedId(it.id)}
                        >
                          <td className="bfs-center bfs-save-cell">
                            {isSaveExcluded(it) ? (
                              <span
                                className="bfs-inplace"
                                data-testid="bfs-inplace"
                                title={`Not part of the batch Save — use “${applyAction?.label ?? 'Apply'}” to change the open drawing in place`}
                                aria-label="Changed in place, not saved with the batch"
                              >
                                ✎
                              </span>
                            ) : (
                              <>
                                <input
                                  type="checkbox"
                                  aria-label={`Save ${it.fileName}`}
                                  data-testid="bfs-include"
                                  checked={it.include}
                                  onChange={(e) => patchItem(it.id, { include: e.target.checked })}
                                />
                                {/* A ticked row that Save will still leave out (operation's saveBlocker) must not look "will be saved". */}
                                {it.include && blockedReason(it) && (
                                  <span className="bfs-blocked" data-testid="bfs-blocked" title={`Left out of Save until fixed: ${blockedReason(it)}`} aria-label={`Left out of Save: ${blockedReason(it)}`}>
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
                            {it.savedAs && <span className="bfs-saved" title={`Saved as ${it.savedAs}`}> ✓ saved</span>}
                            {!it.reviewed && (it.status === 'ready' || it.status === 'warning') && (
                              <span className="bfs-unseen" title="Not reviewed yet" aria-label="Not reviewed yet">
                                ●
                              </span>
                            )}
                          </td>
                          <td>
                            <span className={`bfs-status bfs-status-pill-${it.status}`} title={it.error ?? ''}>
                              {STATUS_LABEL[it.status] ?? it.status}
                            </span>
                          </td>
                          {operation.columns.map((c) => {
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
                                    value={own ?? String(c.value(it) ?? '')}
                                    title={own ?? String(c.value(it) ?? '')}
                                    onFocus={() => setSelectedId(it.id)}
                                    onChange={(e) => setFields(it.id, { [c.id]: e.target.value })}
                                  />
                                  {own !== undefined && (
                                    <button
                                      type="button"
                                      className="bfs-remove"
                                      data-testid={`bfs-reset-${c.id}`}
                                      aria-label={`Reset ${c.header} for ${it.fileName}`}
                                      title="Back to the automatic value"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setFields(it.id, { [c.id]: undefined });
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
                          <td className="bfs-warn-cell" title={[...it.warnings, it.error ?? ''].filter(Boolean).join('\n')}>
                            {it.error ? <span className="bfs-err-text">{it.error}</span> : it.warnings.length > 0 ? `⚠ ${it.warnings.length}` : ''}
                          </td>
                          <td className="bfs-note-cell">
                            <input
                              type="text"
                              className="bfs-note"
                              data-testid="bfs-note-input"
                              data-bfs-cell="note"
                              aria-label={`Note for ${it.fileName}`}
                              placeholder="Note…"
                              value={it.note}
                              onFocus={() => setSelectedId(it.id)}
                              onChange={(e) => patchItem(it.id, { note: e.target.value })}
                            />
                          </td>
                          <td>
                            <button
                              type="button"
                              className="bfs-remove"
                              aria-label={`Remove ${it.fileName} from list`}
                              title="Remove from list (Del)"
                              onClick={(e) => {
                                e.stopPropagation();
                                removeItem(it.id);
                              }}
                            >
                              ✕
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                    {visible.length === 0 && (
                      <tr>
                        <td colSpan={8 + operation.columns.length} className="bfs-dim" style={{ padding: 16 }}>
                          No files match the search/filter.{' '}
                          <button
                            type="button"
                            className="mini-btn"
                            onClick={() => {
                              setSearch('');
                              setFilter('all');
                            }}
                          >
                            Show all
                          </button>
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
            <div className="bfs-list-hint bfs-dim">↑/↓ browse · Space = include/exclude · Enter = edit text / note · Del = remove · Esc = close</div>
          </div>

          <div className="bfs-preview-pane" data-testid="bfs-preview">
            <div className="bfs-preview-bar">
              <button type="button" className="mini-btn" data-testid="bfs-prev" disabled={selIdx <= 0} onClick={() => selIdx > 0 && setSelectedId(visible[selIdx - 1].id)}>
                ◀ Prev
              </button>
              <span className="bfs-preview-name" data-testid="bfs-preview-name" title={selected?.fileName}>
                {selected ? `${selIdx + 1}/${visible.length} · ${selected.fileName}` : 'No file selected'}
              </span>
              <button
                type="button"
                className="mini-btn"
                data-testid="bfs-next"
                disabled={selIdx < 0 || selIdx >= visible.length - 1}
                onClick={() => selIdx >= 0 && selIdx < visible.length - 1 && setSelectedId(visible[selIdx + 1].id)}
              >
                Next ▶
              </button>
              <div className="bfs-seg" role="group" aria-label="Compare mode">
                <button type="button" className={`bfs-seg-btn ${viewMode === 'side' ? 'active' : ''}`} aria-pressed={viewMode === 'side'} data-testid="bfs-view-side" onClick={() => setViewMode('side')}>
                  Side by side
                </button>
                <button type="button" className={`bfs-seg-btn ${viewMode === 'slider' ? 'active' : ''}`} aria-pressed={viewMode === 'slider'} data-testid="bfs-view-slider" onClick={() => setViewMode('slider')}>
                  Slider
                </button>
              </div>
            </div>

            {!selected ? (
              <div className="bfs-preview-empty bfs-dim">Select a file to see before / after.</div>
            ) : selected.status === 'queued' || selected.status === 'processing' ? (
              <div className="bfs-preview-empty bfs-dim">Processing {selected.fileName}…</div>
            ) : selected.status === 'error' ? (
              <div className="bfs-preview-empty">
                <div className="bfs-err-text" data-testid="bfs-preview-error">
                  {selected.error}
                </div>
                <div className="bfs-empty-actions">
                  <button type="button" className="mini-btn accent" onClick={retryErrors}>
                    Retry failed files
                  </button>
                  <button type="button" className="mini-btn" onClick={() => removeItem(selected.id)}>
                    Remove from list
                  </button>
                </div>
              </div>
            ) : viewMode === 'side' ? (
              <div className="bfs-compare-side">
                <figure className="bfs-fig" data-testid="bfs-before">
                  <figcaption>Before</figcaption>
                  <div className="bfs-canvas">{operation.renderPreview(selected, 'before', itemApi(selected.id))}</div>
                </figure>
                <figure className="bfs-fig" data-testid="bfs-after">
                  <figcaption>After</figcaption>
                  <div className="bfs-canvas">{operation.renderPreview(selected, 'after', itemApi(selected.id))}</div>
                </figure>
              </div>
            ) : (
              <div className="bfs-compare-slider">
                <div className="bfs-canvas bfs-slider-stack">
                  <div className="bfs-layer" data-testid="bfs-before">
                    {operation.renderPreview(selected, 'before', itemApi(selected.id))}
                  </div>
                  <div className="bfs-layer bfs-layer-after" data-testid="bfs-after" style={{ clipPath: `inset(0 0 0 ${sliderPct}%)` }}>
                    {operation.renderPreview(selected, 'after', itemApi(selected.id))}
                  </div>
                  <div className="bfs-slider-line" style={{ left: `${sliderPct}%` }} aria-hidden="true" />
                  <span className="bfs-slider-tag bfs-slider-tag-l">Before</span>
                  <span className="bfs-slider-tag bfs-slider-tag-r">After</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={sliderPct}
                  aria-label="Before / after split"
                  data-testid="bfs-slider"
                  onChange={(e) => setSliderPct(Number(e.target.value))}
                />
              </div>
            )}

            {selected && (selected.status === 'ready' || selected.status === 'warning') && (
              <div className="bfs-details">
                {operation.renderDetails?.(selected, itemApi(selected.id))}
                {selected.warnings.length > 0 && (
                  <ul className="bfs-warn-list" data-testid="bfs-warnings">
                    {selected.warnings.map((w, i) => (
                      <li key={i}>⚠ {w}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            {selected && rules.length > 0 && (
              <details className="bfs-overrides" open={Object.keys(selected.overrides).length > 0 || undefined}>
                <summary>
                  Exceptions for this file{Object.keys(selected.overrides).length > 0 ? ` (${Object.keys(selected.overrides).length})` : ''}
                </summary>
                <div className="bfs-override-grid">
                  {rules.map((r) => {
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
                        {r.label}
                        {ov !== undefined && <span className="bfs-dim"> (this file only)</span>}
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
              {overwritePrompt.existing.length} file(s) already exist in “{overwritePrompt.dir.name ?? 'folder'}” (e.g. {overwritePrompt.existing.slice(0, 3).join(', ')}
              ). Overwrite them?
            </span>
            <button
              type="button"
              className="mini-btn accent"
              onClick={async () => {
                const p = overwritePrompt;
                setOverwritePrompt(null);
                setSaving(true);
                try {
                  await writeToFolder(p.dir, p.files, p.itemIds, p.failed);
                } catch (err) {
                  setBanner({ kind: 'error', text: `Save failed: ${err instanceof Error ? err.message : String(err)}` });
                } finally {
                  setSaving(false);
                }
              }}
            >
              Overwrite {overwritePrompt.existing.length}
            </button>
            <button
              type="button"
              className="mini-btn"
              onClick={() => {
                setOverwritePrompt(null);
                setNaming((n) => ({ ...n, mode: 'suffix', suffix: n.suffix || operation.defaultSuffix }));
                setBanner({ kind: 'info', text: 'Nothing written. Use a suffix or pick an empty folder, then Save again.' });
              }}
            >
              Cancel
            </button>
          </div>
        )}

        {confirmClose && (
          <div className="bfs-banner bfs-banner-warn" role="alertdialog" data-testid="bfs-confirm-close">
            <span>{summary.saveable} processed file(s) are not saved yet. Close anyway?</span>
            <button type="button" className="mini-btn" data-testid="bfs-confirm-discard" onClick={onClose}>
              Discard & Close
            </button>
            <button type="button" className="mini-btn accent" onClick={() => setConfirmClose(false)}>
              Keep working
            </button>
          </div>
        )}

        <div className="modal-footer bfs-footer">
          <div className="bfs-save-opts">
            <label>
              Save to{' '}
              <select data-testid="bfs-save-target" value={saveTarget} onChange={(e) => setSaveTarget(e.target.value as SaveTarget)}>
                <option value="zip">ZIP download</option>
                {supportsDirectoryPicker() && <option value="folder">Folder…</option>}
              </select>
            </label>
            <label>
              Name{' '}
              <select
                data-testid="bfs-naming-mode"
                value={naming.mode}
                onChange={(e) => setNaming((n) => ({ ...n, mode: e.target.value as BatchOutputNaming['mode'] }))}
              >
                <option value="suffix">original + suffix</option>
                <option value="same">same as original</option>
              </select>
            </label>
            {naming.mode === 'suffix' && (
              <input
                type="text"
                className="bfs-suffix"
                aria-label="File name suffix"
                data-testid="bfs-suffix"
                value={naming.suffix}
                onChange={(e) => setNaming((n) => ({ ...n, suffix: e.target.value }))}
              />
            )}
            <label>
              <input type="checkbox" data-testid="bfs-include-report" checked={includeReport} onChange={(e) => setIncludeReport(e.target.checked)} /> Report
            </label>
            <button type="button" className="mini-btn" data-testid="bfs-report-csv" disabled={items.length === 0} onClick={() => downloadReport('csv')}>
              CSV
            </button>
            <button type="button" className="mini-btn" data-testid="bfs-report-json" disabled={items.length === 0} onClick={() => downloadReport('json')}>
              JSON
            </button>
          </div>
          <div className="bfs-footer-actions">
            <button type="button" className="btn-secondary" data-testid="bfs-footer-add" onClick={() => fileInputRef.current?.click()}>
              + Add Files…
            </button>
            {applyAction && (
              <button
                type="button"
                className="btn-secondary"
                data-testid="bfs-apply-drawing"
                disabled={!canApplySelected}
                title={canApplySelected ? 'Apply to the open drawing (one Undo step)' : 'Select the “current drawing” row to apply in place'}
                onClick={() => selected && applyAction.apply(selected, { itemCount: items.length })}
              >
                {applyAction.label}
              </button>
            )}
            <button type="button" className="btn-secondary" onClick={requestClose}>
              Close
            </button>
            <button
              type="button"
              className="btn-primary"
              data-testid="bfs-save"
              disabled={saving || summary.saveable === 0 || processingCount > 0}
              title={
                processingCount > 0
                  ? 'Wait until all files are processed'
                  : summary.saveable === 0
                    ? items.length === 0
                      ? 'Add files first'
                      : items.every((it) => isSaveExcluded(it))
                        ? `The open drawing is changed in place with “${applyAction?.label ?? 'Apply'}” — add files for a batch Save`
                        : 'Nothing can be saved yet — check the rows under “To check” / “Errors”'
                    : 'Write the processed files'
              }
              onClick={() => void handleSave()}
            >
              {saving ? 'Saving…' : `Save ${summary.saveable} file(s)`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
