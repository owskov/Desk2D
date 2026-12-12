import { getTauriInvoke, type DataTransferItemLike } from './appPreferences';

/** A picker starting location, never a write permission. Kept only in tab memory. */
export interface SaveOrigin {
  id?: string;
  handle?: Promise<FileSystemHandle | null>;
  /** Exports and copies keep the original drawing's location. */
  copy?: boolean;
}

type PickerWindow = {
  chrome?: { webview?: { postMessageWithAdditionalObjects?(message: string, objects: File[]): void } };
  showSaveFilePicker?(options: { suggestedName: string; startIn: FileSystemHandle }): Promise<FileSystemFileHandle>;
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

export interface DownloadBlobResult {
  saved: boolean;
  cancelled: boolean;
  via: 'tauri' | 'browser' | 'picker';
  path?: string;
  error?: string;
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

function triggerBrowserBlobDownload(blob: Blob, filename: string): boolean {
  if (typeof document === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
    return false;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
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
  opts?: { win?: unknown; origin?: SaveOrigin },
): Promise<DownloadBlobResult> {
  const safeName = (filename || 'drawing.f2d').trim() || 'drawing.f2d';
  const tauriInvoke = getTauriInvoke(opts?.win);
  if (tauriInvoke) {
    return enqueueNativeSave(async () => {
      try {
        const bytes = await readBlobAsUint8Array(blob);
        const dataBase64 = uint8ArrayToBase64(bytes);
        const res = (await tauriInvoke('save_exported_file', {
          filename: safeName,
          dataBase64,
          ...(opts?.origin?.id ? { originId: opts.origin.id } : {}),
          ...(opts?.origin?.copy ? { saveCopy: true } : {}),
        })) as { saved?: boolean; cancelled?: boolean; path?: string } | null | undefined;
        if (res && typeof res === 'object') {
          if (res.cancelled) {
            return { saved: false, cancelled: true, via: 'tauri' };
          }
          if (res.saved) {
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
          const ok = triggerBrowserBlobDownload(blob, safeName);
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
  const origin = opts?.origin;
  const startIn = await origin?.handle;
  if (startIn?.kind === 'file' && win?.showSaveFilePicker) {
    try {
      const picked = await win.showSaveFilePicker({ suggestedName: safeName, startIn });
      const writer = await picked.createWritable();
      try {
        await writer.write(blob);
        await writer.close();
      } catch (error) {
        await writer.abort().catch(() => undefined);
        throw error;
      }
      if (origin && !origin.copy) origin.handle = Promise.resolve(picked);
      return { saved: true, cancelled: false, via: 'picker', path: picked.name };
    } catch (error) {
      if ((error as Error)?.name === 'AbortError') return { saved: false, cancelled: true, via: 'picker' };
      return { saved: false, cancelled: false, via: 'picker', error: String(error) };
    }
  }
  const ok = triggerBrowserBlobDownload(blob, safeName);
  return { saved: ok, cancelled: false, via: 'browser' };
}

/** Convenience wrapper returning the save outcome promise so callers can await or inspect results. */
export function downloadBlob(blob: Blob, filename: string, origin?: SaveOrigin): Promise<DownloadBlobResult> {
  return downloadBlobFile(blob, filename, { origin });
}
