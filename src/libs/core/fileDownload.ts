import { getTauriInvoke, type DataTransferItemLike } from './appPreferences';
import { DXF_BUFFER_LIMIT } from './dxfPreflight';
import { noteFileWrite } from './savedDrawing';
import { fileFingerprint } from './duplicateOpen';
import { COPY_MAX_BYTES, recentDrawingsAvailable, recentKindOf, rememberRecentDrawing } from './recentDrawings';

/** Picker hints are distinct from the last successful, user-selected write. In memory only. */
export interface SaveOrigin {
  id?: string;
  protectExisting?: boolean;
  dxfVersion?: 'AC1015' | 'AC1024' | 'AC1032';
  destination?: { name: string; key?: string; file?: FileSystemFileHandle; modified?: number; size?: number };
  handle?: Promise<FileSystemHandle | null>;
  /** Exports and copies keep the original drawing's location. */
  copy?: boolean;
  /** Explicit Save As can establish a destination even for a newly created drawing. */
  choose?: boolean;
  /**
   * A copy that may replace the drawing's own bound file: the user agreed to what DWG loses for this drawing.
   * Never set for a protected original, which always goes to a new file.
   */
  replaceOwn?: boolean;
  /**
   * The drawing was opened from a DWG another program may have written (anything not saved by Desk2D in this
   * session). Its original is never replaced, and the first DWG save says what the new file lacks. Counts come from
   * reading the file (R13 and later): `dropped` per entity type, 3D objects left out, tables that became lines and text.
   */
  foreignDwg?: { dropped?: Record<string, number>; omitted3d?: number; tables?: number };
}

type PickerWindow = {
  chrome?: { webview?: { postMessageWithAdditionalObjects?(message: string, objects: File[]): void } };
  showSaveFilePicker?(options: { suggestedName: string; startIn?: FileSystemHandle }): Promise<FileSystemFileHandle>;
};

/** Capture handles synchronously during drop, before any file in the list is parsed. */
export function fileSaveOrigin(file: File, item?: DataTransferItemLike, win: PickerWindow = window as PickerWindow): SaveOrigin | undefined {
  try {
    if (getTauriInvoke(win) && win.chrome?.webview?.postMessageWithAdditionalObjects) {
      const id = crypto.randomUUID().replace(/-/g, '');
      win.chrome.webview.postMessageWithAdditionalObjects('desk2d-origin:' + id, [file]);
      return { id };
    }
    if (win.showSaveFilePicker && item?.getAsFileSystemHandle) {
      return { handle: item.getAsFileSystemHandle().catch(() => null) };
    }
  } catch {
    // Virtual files, older webviews and permission-limited browsers may lack a source location.
  }
}

export function historyGiB(): number {
  try {
    const value = Number(localStorage.getItem('desk2d.recoveryGiB'));
    if ([1, 4, 10, 20].includes(value)) return value;
  } catch { /* use default */ }
  return 4;
}

/** Never accept a path from JS. The host checks both the native origin and the exact bytes parsed. */
export async function bindOpenedDrawing(origin: SaveOrigin | undefined, name: string, buf: ArrayBuffer, safe: boolean) {
  if (!origin?.id || !safe || origin.copy) {
    if (origin && !safe) origin.protectExisting = true;
    return;
  }
  try {
    const invoke = getTauriInvoke();
    if (!invoke) return;
    const hashes: string[] = [];
    const chunk = 4 << 20;
    for (let i = 0; i < buf.byteLength; i += chunk) {
      const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(buf, i, Math.min(chunk, buf.byteLength - i)));
      hashes.push(Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join(''));
    }
    if (await invoke('bind_open_drawing', {id: origin.id, name, hashes})) {
      origin.destination = {key: origin.id, name};
      return;
    }
  } catch { /* unavailable, replaced or read-only */ }
  origin.protectExisting = true;
}

interface BoundTab {
  tabId: string;
  sourceFileName?: string;
  saveOrigin?: SaveOrigin;
}

/** Saving an older revision changes the file, but cannot settle newer edits or retarget another drawing. */
export function refreshSaveBinding(snapshot: BoundTab, live: BoundTab | undefined,
  written: SaveOrigin, settled: boolean, direct: boolean, fileName: string): void {
  if (!snapshot.saveOrigin || !live || snapshot.tabId !== live.tabId || snapshot.saveOrigin !== live.saveOrigin) return;
  const previous = snapshot.saveOrigin.destination;
  const sameFile = direct && previous?.name === fileName && live.sourceFileName === snapshot.sourceFileName &&
    written.destination?.name === fileName &&
    (previous.file ? written.destination.file === previous.file : !!previous.key && written.destination.key === previous.key);
  if (settled || sameFile) Object.assign(snapshot.saveOrigin, written);
}

export interface DownloadBlobResult {
  saved: boolean;
  cancelled: boolean;
  via: 'tauri' | 'browser' | 'picker';
  path?: string;
  error?: string;
  /** Set when the file exceeds what the desktop app can save (`MAX_DESKTOP_SAVE_BYTES`); nothing was written. */
  tooLargeBytes?: number;
}

/** Desktop saves above this size are streamed to the host in raw-binary chunks (no base64 copy). */
export const RAW_DESKTOP_SAVE_THRESHOLD_BYTES = 32 * 1024 * 1024;
/** Largest file the desktop host accepts for a native save (mirrors `MAX_STREAMED_EXPORT_FILE_BYTES`). */
export const MAX_DESKTOP_SAVE_BYTES = 1024 * 1024 * 1024;
export function desktopSaveLimit(filename: string): number {
  return /\.dxf$/i.test(filename) ? DXF_BUFFER_LIMIT - 1 : MAX_DESKTOP_SAVE_BYTES;
}
/** Bytes per streamed chunk: the page holds one chunk at a time, never a full copy of the file. */
export const DESKTOP_SAVE_CHUNK_BYTES = 16 * 1024 * 1024;

/** Tauri v2 `invoke` also accepts a raw binary body plus request headers. */
type RawTauriInvokeFn = (
  cmd: string,
  body: Uint8Array,
  options: { headers: Record<string, string> },
) => Promise<unknown>;

function formatMiB(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(0);
}

async function streamBlobToDesktopSave(
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>,
  blob: Blob,
  filename: string,
  originArgs: { originId?: string; saveCopy?: boolean } = {},
): Promise<unknown> {
  const begin = (await invoke('begin_streamed_export_save', { filename, totalBytes: blob.size, ...originArgs })) as
    | { cancelled?: boolean; token?: string }
    | null
    | undefined;
  if (begin?.cancelled) return { saved: false, cancelled: true };
  if (typeof begin?.token !== 'string') throw new Error('Desktop save did not start.');
  const token = begin.token;
  let written = false;
  try {
    for (let offset = 0; offset < blob.size; offset += DESKTOP_SAVE_CHUNK_BYTES) {
      const chunk = new Uint8Array(await blob.slice(offset, offset + DESKTOP_SAVE_CHUNK_BYTES).arrayBuffer());
      await (invoke as unknown as RawTauriInvokeFn)('append_streamed_export_save', chunk, {
        headers: { 'x-desk2d-save-token': token },
      });
    }
    written = true;
  } finally {
    // A failed write leaves the destination's previous contents untouched.
    if (!written) await invoke('finish_streamed_export_save', { token, commit: false }).catch(() => undefined);
  }
  return invoke('finish_streamed_export_save', { token, commit: true });
}

/** Serialize native OS Save As dialogs so rapid multi-file calls never overlap. */
let nativeSaveQueue: Promise<unknown> = Promise.resolve();

function enqueueNativeSave<T>(task: () => Promise<T>): Promise<T> {
  const run = nativeSaveQueue.then(task, task);
  nativeSaveQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function isUnsupportedSaveCommandError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '');
  return /unknown command|command\s+.*not found|not allowed|not implemented/i.test(msg);
}

/** Extract a clean basename from a native OS path (`/` or `\`) without keeping directory segments. */
export function basenameFromPath(filePath: string): string {
  const trimmed = String(filePath || '').trim();
  if (!trimmed) return '';
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || '';
}

/**
 * Convert raw bytes to standard RFC 4648 Base64 without blowing the JS call stack on
 * multi-megabyte PDFs, DWGs, or batch ZIP exports.
 */
export function uint8ArrayToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  const CHUNK_SIZE = 0x8000; // 32 KiB
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += CHUNK_SIZE) {
    const slice = bytes.subarray(offset, offset + CHUNK_SIZE);
    let chunk = '';
    for (let i = 0; i < slice.length; i++) {
      chunk += String.fromCharCode(slice[i]);
    }
    parts.push(chunk);
  }
  return btoa(parts.join(''));
}

async function readBlobAsUint8Array(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') {
    return new Uint8Array(await blob.arrayBuffer());
  }
  return new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (reader.result instanceof ArrayBuffer) {
        resolve(new Uint8Array(reader.result));
      } else {
        reject(new Error('Failed to read Blob as ArrayBuffer'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('FileReader error'));
    reader.readAsArrayBuffer(blob);
  });
}

async function triggerBrowserBlobDownload(blob: Blob, filename: string): Promise<boolean> {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return false;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  // The download event can be followed immediately by a reload. Finish the optional
  // local copy before exposing that event, even when the previous copy has the same name.
  if (recentKindOf(filename)) await rememberSavedFile(blob, filename);
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Keep the object URL alive long enough for WebKit/Safari and large exports to finish reading.
  const schedule = typeof window !== 'undefined' && typeof window.setTimeout === 'function'
    ? window.setTimeout.bind(window)
    : setTimeout;
  schedule(() => {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // ignore revoke errors
    }
  }, 60_000);
  return true;
}

/**
 * Cross-platform file save helper:
 * - Inside the native Tauri desktop app (Windows WebView2, macOS WKWebView, Linux WebKitGTK),
 *   serializes and invokes the native OS "Save As" dialog (`save_exported_file`) so exports work
 *   reliably on macOS and Linux WebKit where `<a download href="blob:...">` is ignored or blocked.
 * - Real native write/size errors are surfaced to the caller (`saved: false, error`) rather than
 *   silently lost; browser `<a download>` fallback is used ONLY when outside Tauri or when an older
 *   desktop host lacks the `save_exported_file` command.
 */
export async function downloadBlobFile(
  blob: Blob,
  filename: string,
  opts?: { win?: unknown; origin?: SaveOrigin; direct?: boolean; renewActivation?: (name: string) => Promise<boolean> },
): Promise<DownloadBlobResult> {
  const result = await writeBlobFile(blob, filename, opts);
  // Even a failed write may have reached the file: an open tab with this name can no longer trust its saved copy.
  if (!result.cancelled) noteFileWrite(filename, result.path);
  if (result.saved && result.via === 'picker') void rememberSavedFile(blob, filename, result);
  return result;
}

/** Handles of files just written through the browser's own Save dialog (seneste-filer-web). */
const pickedFiles = new WeakMap<DownloadBlobResult, FileSystemFileHandle>();

/** seneste-filer-web: a drawing or template saved in the browser goes to the top of Recent Drawings. Never throws. */
async function rememberSavedFile(blob: Blob, filename: string, picked?: DownloadBlobResult): Promise<void> {
  try {
    const name = picked?.path ? basenameFromPath(picked.path) : filename;
    if (!recentKindOf(name) || !recentDrawingsAvailable()) return;
    const small = blob.size <= COPY_MAX_BYTES;
    await rememberRecentDrawing({
      name,
      how: picked ? 'picked' : 'downloaded',
      handle: picked && pickedFiles.get(picked),
      bytes: small ? blob : undefined,
      hash: small ? await fileFingerprint(blob) : null,
    });
  } catch { /* the list is optional */ }
}

async function writeBlobFile(
  blob: Blob,
  filename: string,
  opts?: { win?: unknown; origin?: SaveOrigin; direct?: boolean; renewActivation?: (name: string) => Promise<boolean> },
): Promise<DownloadBlobResult> {
  const safeName = (filename || 'drawing.f2d').trim() || 'drawing.f2d';
  const origin = opts?.origin;
  const previous = origin?.destination;
  const direct = opts?.direct && (!origin?.copy || origin.replaceOwn) && !origin?.protectExisting && previous?.name === safeName
    ? previous : undefined;
  const tauriInvoke = getTauriInvoke(opts?.win);
  if (tauriInvoke) {
    return enqueueNativeSave(async () => {
      try {
        const limit = desktopSaveLimit(safeName);
        if (blob.size > limit) {
          return {
            saved: false,
            cancelled: false,
            via: 'tauri',
            error: `File is too large to save (${formatMiB(blob.size)} MiB; limit ${limit} bytes).`,
            tooLargeBytes: blob.size,
          };
        }
        // Large drawings are streamed: the host asks for the destination, then receives raw-binary
        // chunks read one at a time from the Blob. Base64 text would triple memory and exceed the
        // host's base64 payload cap (128 MiB), and one whole-file body would keep extra full copies.
        // The save dialog starts in the folder of the drawing the save came from (when known).
        const key = direct?.key ?? (origin && (!origin.copy || origin.replaceOwn) ? crypto.randomUUID().replace(/-/g, '') : undefined);
        const originArgs = {
          ...(origin && /\.(dxf|dwg|f2d)$/i.test(safeName) ? { historyGib: historyGiB() } : {}),
          ...(origin?.protectExisting ? { newFileOnly: true } : {}),
          ...(key ? { rememberKey: key } : {}),
          ...(direct?.key ? { directKey: direct.key } : {}),
          ...(opts?.origin?.id ? { originId: opts.origin.id } : {}),
          ...(opts?.origin?.copy && !opts.origin.replaceOwn ? { saveCopy: true } : {}),
        };
        const res = (blob.size > RAW_DESKTOP_SAVE_THRESHOLD_BYTES
          ? await streamBlobToDesktopSave(tauriInvoke, blob, safeName, originArgs)
          : await tauriInvoke('save_exported_file', {
            filename: safeName,
            dataBase64: uint8ArrayToBase64(await readBlobAsUint8Array(blob)),
            ...originArgs,
          })) as { saved?: boolean; cancelled?: boolean; path?: string } | null | undefined;
        if (res && typeof res === 'object') {
          if (res.cancelled) {
            return { saved: false, cancelled: true, via: 'tauri' };
          }
          if (res.saved) {
            if (origin && key && res.path) {
              origin.destination = { key, name: basenameFromPath(res.path) };
              origin.protectExisting = false;
            }
            return {
              saved: true,
              cancelled: false,
              via: 'tauri',
              ...(typeof res.path === 'string' ? { path: res.path } : {}),
            };
          }
        }
        return {
          saved: false,
          cancelled: false,
          via: 'tauri',
          error: 'Desktop save dialog did not confirm file write.',
        };
      } catch (err) {
        if (isUnsupportedSaveCommandError(err)) {
          const ok = await triggerBrowserBlobDownload(blob, safeName);
          return { saved: ok, cancelled: false, via: 'browser' };
        }
        return {
          saved: false,
          cancelled: false,
          via: 'tauri',
          error: err instanceof Error ? err.message : String(err ?? 'Desktop save failed.'),
        };
      }
    });
  }

  const win = (opts?.win ?? (typeof window !== 'undefined' ? window : null)) as PickerWindow | null;
  const startIn = await origin?.handle;
  if ((origin?.choose || opts?.direct || startIn?.kind === 'file' || direct?.file) && win?.showSaveFilePicker) {
    try {
      let picked = direct?.file;
      if (!picked) {
        const pickerOptions = { suggestedName: safeName, ...(startIn ? { startIn } : {}) };
        try {
          picked = await win.showSaveFilePicker(pickerOptions);
        } catch (error) {
          // A slow export can outlive the click that started it. Keep the Blob and ask for one
          // fresh gesture. Never retry a cancellation, a write failure or a direct overwrite.
          if ((error as Error)?.name !== 'SecurityError' || !opts?.renewActivation) throw error;
          if (!await opts.renewActivation(safeName)) return { saved: false, cancelled: true, via: 'picker' };
          picked = await win.showSaveFilePicker(pickerOptions);
        }
      }
      const checkUnchanged = async () => {
        // A protected original (an opened DWG, or one whose version or contents cannot be kept) is never replaced,
        // not even by a save that loses nothing Desk2D shows. Without a file handle the original cannot be told
        // apart from any other file, so a protected save only goes to a new (empty) file, as on the desktop.
        if (origin?.protectExisting && (await picked.getFile()).size > 0) {
          throw new Error(origin.copy && !origin.replaceOwn
            ? 'Choose a new file name for the copy. Existing drawings are protected.'
            : 'Choose a new file name. The original drawing is protected.');
        }
        if (!direct?.file) return;
        const disk = await picked.getFile();
        if (disk.size !== direct.size || disk.lastModified !== direct.modified) {
          throw new Error('The file changed outside Desk2D. Use Save As to save a separate copy.');
        }
      };
      await checkUnchanged();
      const writer = await picked.createWritable();
      try {
        await writer.write(blob);
        await checkUnchanged();
        await writer.close();
      } catch (error) {
        await writer.abort().catch(() => undefined);
        throw error;
      }
      if (origin && (!origin.copy || origin.replaceOwn)) {
        origin.handle = Promise.resolve(picked);
        origin.destination = undefined;
        // The drawing is now bound to the file just written in full; the protected original was not touched.
        origin.protectExisting = false;
        if (picked.getFile) {
          const disk = await picked.getFile().catch(() => null);
          if (disk?.size === blob.size) origin.destination = {
            file: picked, name: picked.name, size: disk.size, modified: disk.lastModified,
          };
        }
      }
      const written: DownloadBlobResult = { saved: true, cancelled: false, via: 'picker', path: picked.name };
      pickedFiles.set(written, picked);
      return written;
    } catch (error) {
      if ((error as Error)?.name === 'AbortError') return { saved: false, cancelled: true, via: 'picker' };
      return { saved: false, cancelled: false, via: 'picker', error: String(error) };
    }
  }
  const ok = await triggerBrowserBlobDownload(blob, safeName);
  return { saved: ok, cancelled: false, via: 'browser' };
}

/** Convenience wrapper returning the save outcome promise so callers can await or inspect results. */
export function downloadBlob(blob: Blob, filename: string, origin?: SaveOrigin): Promise<DownloadBlobResult> {
  return downloadBlobFile(blob, filename, { origin });
}
