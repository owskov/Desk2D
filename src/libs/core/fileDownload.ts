import { getTauriInvoke } from './appPreferences';

export interface DownloadBlobResult {
  saved: boolean;
  cancelled: boolean;
  via: 'tauri' | 'browser';
  path?: string;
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
  // Fallback for older/mocked Blob implementations in unit tests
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
 *   invokes the native OS "Save As" dialog (`save_exported_file`) so exports work reliably on
 *   macOS and Linux WebKit where `<a download href="blob:...">` is ignored or blocked.
 * - In standard browser mode (or if an older desktop host lacks `save_exported_file`), falls back
 *   to an `<a download>` blob download with a WebKit-safe object URL lifetime.
 */
export async function downloadBlobFile(
  blob: Blob,
  filename: string,
  opts?: { win?: unknown },
): Promise<DownloadBlobResult> {
  const safeName = (filename || 'drawing.f2d').trim() || 'drawing.f2d';
  const tauriInvoke = getTauriInvoke(opts?.win);
  if (tauriInvoke) {
    try {
      const bytes = await readBlobAsUint8Array(blob);
      const dataBase64 = uint8ArrayToBase64(bytes);
      const res = (await tauriInvoke('save_exported_file', {
        filename: safeName,
        dataBase64,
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
    } catch {
      // Fall through to browser blob download if running against an older Tauri host or IPC error
    }
  }

  const ok = triggerBrowserBlobDownload(blob, safeName);
  return { saved: ok, cancelled: false, via: 'browser' };
}

/** Fire-and-forget convenience wrapper for synchronous UI event handlers. */
export function downloadBlob(blob: Blob, filename: string): void {
  void downloadBlobFile(blob, filename);
}
