/**
 * Desk2D shared batch-file model (pure, framework-free).
 *
 * Used by the generic `BatchFileStudio` component (`src/components/batch/`) so every batch
 * operation in Desk2D (DXF laser cleanup, engrave filename, …) shares one list / free-text
 * note / before-after / Save experience. See `src/components/batch/README.md` for the API.
 *
 * Nothing in here touches the DOM or React — everything is unit-testable in Vitest.
 */

export type BatchItemStatus = 'queued' | 'processing' | 'ready' | 'warning' | 'error';

/** Where an item comes from: a file the user added, or host-provided data (e.g. the open drawing). */
export type BatchSource =
  | { kind: 'file'; file: Blob & { name: string }; relPath?: string }
  /**
   * `label` is shown in the list (»Current drawing — Tegning1«); `outputName` names the saved file (`Tegning1.dxf`),
   * so a file on disk never carries the list's wording. Without it the label names the file.
   */
  | { kind: 'custom'; label: string; data: unknown; outputName?: string; initialFields?: Record<string, string> };

/** Per-item override of one operation rule: `undefined` = follow the global profile. */
export type BatchOverrides = Record<string, boolean>;

export interface BatchItem<R = unknown> {
  id: string;
  fileName: string;
  /** Folder-relative path when added from a folder picker (display only). */
  relPath?: string;
  sizeBytes?: number;
  source: BatchSource;
  status: BatchItemStatus;
  result?: R;
  warnings: string[];
  error?: string;
  /** Free-text note column (included in the report). */
  note: string;
  /**
   * Per-file values of the operation's editable columns (`BatchColumn.editable`) and other per-file
   * operation data (e.g. a manual placement; keys starting with `_` are internal and not searched).
   * Changing a field re-processes the item.
   */
  fields: Record<string, string>;
  /** Per-file rule overrides (rule id → forced on/off). */
  overrides: BatchOverrides;
  /** Included when saving (user can untick individual files). */
  include: boolean;
  /** The user has looked at this item's preview. */
  reviewed: boolean;
  /** Set after a successful Save. */
  savedAs?: string;
  /** This row had unsaved output just before it was requeued. */
  pendingUnsaved?: boolean;
}

export type BatchStatusFilter = 'all' | 'warnings' | 'errors' | 'unreviewed' | 'excluded' | 'noted';

let idSeq = 0;
export function nextBatchItemId(prefix = 'bi'): string {
  idSeq += 1;
  return `${prefix}_${Date.now().toString(36)}_${idSeq}`;
}

/** Stable identity used to ignore the same file being added twice. */
export function batchSourceKey(source: BatchSource): string {
  if (source.kind === 'custom') return `custom:${source.label}`;
  const f = source.file as Blob & { name: string; lastModified?: number };
  return `file:${source.relPath ?? f.name}:${f.size}:${f.lastModified ?? 0}`;
}

export function createBatchItem<R = unknown>(source: BatchSource): BatchItem<R> {
  const fileName = source.kind === 'file' ? source.file.name : source.label;
  return {
    id: nextBatchItemId(),
    fileName,
    relPath: source.kind === 'file' ? source.relPath : undefined,
    sizeBytes: source.kind === 'file' ? source.file.size : undefined,
    source,
    status: 'queued',
    warnings: [],
    note: '',
    fields: source.kind === 'custom' ? { ...source.initialFields } : {},
    overrides: {},
    include: true,
    reviewed: false,
  };
}

/**
 * Append new sources to an item list, skipping duplicates (same name/size/date) and files whose
 * name does not match `accept` (comma-separated extension list like `.dxf,.dwg`).
 */
export function appendBatchSources<R>(
  items: readonly BatchItem<R>[],
  sources: readonly BatchSource[],
  accept?: string,
): { items: BatchItem<R>[]; added: BatchItem<R>[]; skippedDuplicate: string[]; skippedUnsupported: string[] } {
  const known = new Set(items.map((it) => batchSourceKey(it.source)));
  const exts = (accept ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter((s) => s.startsWith('.'));
  const added: BatchItem<R>[] = [];
  const skippedDuplicate: string[] = [];
  const skippedUnsupported: string[] = [];
  for (const src of sources) {
    const name = src.kind === 'file' ? src.file.name : src.label;
    if (src.kind === 'file' && exts.length > 0 && !exts.some((e) => name.toLowerCase().endsWith(e))) {
      skippedUnsupported.push(name);
      continue;
    }
    const key = batchSourceKey(src);
    if (known.has(key)) {
      skippedDuplicate.push(name);
      continue;
    }
    known.add(key);
    added.push(createBatchItem<R>(src));
  }
  return { items: [...items, ...added], added, skippedDuplicate, skippedUnsupported };
}

export function batchItemMatchesFilter<R>(item: BatchItem<R>, filter: BatchStatusFilter, search: string): boolean {
  switch (filter) {
    case 'warnings':
      if (item.status !== 'warning' && item.warnings.length === 0) return false;
      break;
    case 'errors':
      if (item.status !== 'error') return false;
      break;
    case 'unreviewed':
      // Only a file with a result to look at can be reviewed: errors and files still in progress are not counted.
      if (item.reviewed || (item.status !== 'ready' && item.status !== 'warning')) return false;
      break;
    case 'excluded':
      if (item.include) return false;
      break;
    case 'noted':
      if (!item.note.trim()) return false;
      break;
    default:
      break;
  }
  const q = search.trim().toLowerCase();
  if (!q) return true;
  return (
    item.fileName.toLowerCase().includes(q) ||
    (item.relPath ?? '').toLowerCase().includes(q) ||
    item.note.toLowerCase().includes(q) ||
    // Keys starting with `_` hold internal per-file data (e.g. a JSON placement) and are not searchable.
    Object.entries(item.fields ?? {}).some(([k, v]) => !k.startsWith('_') && v.toLowerCase().includes(q)) ||
    item.warnings.some((w) => w.toLowerCase().includes(q)) ||
    (item.error ?? '').toLowerCase().includes(q)
  );
}

export type BatchSortValue = string | number | null | undefined;

/** Natural, locale-aware compare (so `part2.dxf` sorts before `part10.dxf`). */
export function compareBatchValues(a: BatchSortValue, b: BatchSortValue): number {
  const aNil = a === null || a === undefined || a === '';
  const bNil = b === null || b === undefined || b === '';
  if (aNil && bNil) return 0;
  if (aNil) return 1;
  if (bNil) return -1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' });
}

export function sortBatchItems<R>(
  items: readonly BatchItem<R>[],
  getValue: (item: BatchItem<R>) => BatchSortValue,
  dir: 'asc' | 'desc',
): BatchItem<R>[] {
  const indexed = items.map((it, i) => ({ it, i }));
  indexed.sort((x, y) => {
    const c = compareBatchValues(getValue(x.it), getValue(y.it));
    if (c !== 0) return dir === 'asc' ? c : -c;
    return x.i - y.i;
  });
  return indexed.map((x) => x.it);
}

/** Keyboard navigation helper for ArrowUp/Down, PageUp/Down, Home/End. */
export function nextBatchIndex(current: number, length: number, key: string, pageSize = 10): number {
  if (length <= 0) return -1;
  const cur = current < 0 ? -1 : Math.min(current, length - 1);
  switch (key) {
    case 'ArrowDown':
      return Math.min(length - 1, cur + 1);
    case 'ArrowUp':
      return Math.max(0, cur < 0 ? 0 : cur - 1);
    case 'PageDown':
      return Math.min(length - 1, Math.max(0, cur) + pageSize);
    case 'PageUp':
      return Math.max(0, cur - pageSize);
    case 'Home':
      return 0;
    case 'End':
      return length - 1;
    default:
      return cur;
  }
}

const INVALID_FILE_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g;

export function sanitizeBatchFileName(name: string): string {
  const cleaned = name.replace(INVALID_FILE_CHARS, '_').replace(/\s+$/g, '').replace(/^\.+/, '');
  return cleaned || 'file';
}

export interface BatchOutputNaming {
  /** `suffix`: `part.dxf` → `part_laser.dxf`; `same`: keep the original file name. */
  mode: 'suffix' | 'same';
  suffix: string;
  /** Output extension including the dot, e.g. `.dxf`. Defaults to the input extension. */
  ext?: string;
}

export function buildBatchOutputFileName(inputName: string, naming: BatchOutputNaming): string {
  const base = inputName.replace(/^.*[\\/]/, '');
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const inExt = dot > 0 ? base.slice(dot) : '';
  const ext = naming.ext ?? inExt;
  const suffix = naming.mode === 'suffix' ? sanitizeBatchFileName(naming.suffix || '_clean') : '';
  return sanitizeBatchFileName(`${stem}${suffix}${ext}`);
}

/** The name a saved file is built from: the drawing's own name for the open drawing, the file name otherwise. */
export function batchItemOutputName(item: Pick<BatchItem, 'fileName' | 'source'>): string {
  return item.source.kind === 'custom' && item.source.outputName ? item.source.outputName : item.fileName;
}

/** Make every output name unique (case-insensitive, Windows-safe) by appending ` (2)`, ` (3)`, … */
export function uniquifyBatchFileNames(names: readonly string[]): string[] {
  const used = new Set<string>();
  return names.map((name) => {
    let candidate = name;
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    let n = 2;
    while (used.has(candidate.toLowerCase())) {
      candidate = `${stem} (${n})${ext}`;
      n += 1;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

export interface BatchSummary {
  total: number;
  ready: number;
  warning: number;
  error: number;
  pending: number;
  included: number;
  /** Files with a result to look at (OK or "to check"): the "reviewed" count is out of these, never out of errors. */
  reviewable: number;
  reviewed: number;
  saveable: number;
}

/**
 * Counts for the header/footer. `canSave` (optional, from the operation) narrows which processed
 * items produce an output file — e.g. a cleanup that left no cut geometry.
 */
export function summarizeBatch<R>(items: readonly BatchItem<R>[], canSave?: (item: BatchItem<R>) => boolean): BatchSummary {
  const s: BatchSummary = { total: items.length, ready: 0, warning: 0, error: 0, pending: 0, included: 0, reviewable: 0, reviewed: 0, saveable: 0 };
  for (const it of items) {
    if (it.status === 'ready') s.ready += 1;
    else if (it.status === 'warning') s.warning += 1;
    else if (it.status === 'error') s.error += 1;
    else s.pending += 1;
    if (it.include) s.included += 1;
    if (it.status === 'ready' || it.status === 'warning') {
      s.reviewable += 1;
      if (it.reviewed) s.reviewed += 1;
    }
    if (isBatchItemSaveable(it, canSave)) s.saveable += 1;
  }
  return s;
}

// The review denominator belongs to the studio, not the exported JSON schema.
export function batchReportSummary({ reviewable: _reviewable, ...summary }: BatchSummary) {
  return summary;
}

/** Keep the close warning across recalculation, without turning an untouched preview into unsaved work. */
export function requeueBatchItem<R>(item: BatchItem<R>, hadEdits: boolean, canSave?: (item: BatchItem<R>) => boolean): BatchItem<R> {
  return {
    ...item,
    status: 'queued',
    savedAs: undefined,
    pendingUnsaved: hadEdits && hasUnsavedOutput(item, canSave),
  };
}

export function hasUnsavedOutput<R>(item: BatchItem<R>, canSave?: (item: BatchItem<R>) => boolean): boolean {
  if (item.savedAs || !item.include) return false;
  if (item.status === 'queued' || item.status === 'processing') {
    return Boolean(item.pendingUnsaved);
  }
  return isBatchItemSaveable(item, canSave);
}

export function countUnsavedOutput<R>(items: readonly BatchItem<R>[], canSave?: (item: BatchItem<R>) => boolean): number {
  let n = 0;
  for (const it of items) if (hasUnsavedOutput(it, canSave)) n += 1;
  return n;
}

/** Included, processed (OK or "check") and accepted by the operation's optional `canSave`. */
export function isBatchItemSaveable<R>(item: BatchItem<R>, canSave?: (item: BatchItem<R>) => boolean): boolean {
  if (!item.include || (item.status !== 'ready' && item.status !== 'warning')) return false;
  return canSave ? canSave(item) : true;
}

export interface BatchSkippedEntry {
  id: string;
  fileName: string;
  reason: string;
}

/**
 * Ticked (`include === true`) processed or errored rows that Save will leave out, with their reason:
 * error rows, operation `saveBlocker` rows (e.g. "text does not fit"), and rows with `!canSave` (no output).
 */
export function collectUnsaveableIncludedItems<R>(
  items: readonly BatchItem<R>[],
  opts: {
    saveCustomSources?: boolean;
    saveBlocker?: (item: BatchItem<R>) => string | null;
    canSave?: (item: BatchItem<R>) => boolean;
    formatError?: (error: string) => string;
    noOutputReason: string;
  },
): BatchSkippedEntry[] {
  const skipped: BatchSkippedEntry[] = [];
  for (const it of items) {
    if (!it.include || it.status === 'queued' || it.status === 'processing') continue;
    if (opts.saveCustomSources === false && it.source.kind === 'custom') continue;
    if (it.status === 'error') {
      const reason = (opts.formatError ? opts.formatError(it.error ?? '') : (it.error ?? '')).trim() || opts.noOutputReason;
      skipped.push({ id: it.id, fileName: it.fileName, reason });
      continue;
    }
    const blocker = opts.saveBlocker?.(it);
    if (blocker) {
      skipped.push({ id: it.id, fileName: it.fileName, reason: blocker });
      continue;
    }
    if (opts.canSave && !opts.canSave(it)) {
      skipped.push({ id: it.id, fileName: it.fileName, reason: opts.noOutputReason });
    }
  }
  return skipped;
}

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  // Neutralise spreadsheet formula injection from file names / notes.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\r\n;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** RFC 4180 CSV with a header row built from the union of row keys (first-seen order). */
export function buildBatchCsv(rows: readonly Record<string, unknown>[]): string {
  const headers: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    for (const k of Object.keys(r)) {
      if (!seen.has(k)) {
        seen.add(k);
        headers.push(k);
      }
    }
  }
  const lines = [headers.map(csvCell).join(',')];
  for (const r of rows) lines.push(headers.map((h) => csvCell(r[h])).join(','));
  return lines.join('\r\n') + '\r\n';
}

/** Generic report columns every batch report starts with. */
export function baseBatchReportRow<R>(item: BatchItem<R>): Record<string, string | number> {
  return {
    file: item.relPath ?? item.fileName,
    status: item.status,
    included: item.include ? 'yes' : 'no',
    reviewed: item.reviewed ? 'yes' : 'no',
    savedAs: item.savedAs ?? '',
    warnings: item.warnings.join(' | '),
    error: item.error ?? '',
    note: item.note,
    overrides: Object.entries(item.overrides)
      .map(([k, v]) => `${k}=${v ? 'on' : 'off'}`)
      .join(' '),
  };
}

export function formatBatchBytes(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} kB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
