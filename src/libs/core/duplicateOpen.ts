/**
 * Opening a file that is already open (ny-fane-navne-dubletfil-01).
 *
 * A browser never tells the page where a picked or dropped file lives, and the desktop app keeps paths out of
 * the page on purpose. Desk2D therefore calls a file "the same" only when it has the same name as an open tab
 * AND exactly the same bytes as the file that tab was opened from. Then opening it again would only give an
 * identical copy, so Desk2D switches to the open tab instead. When the name matches but the contents differ, or
 * cannot be compared, the file opens in a new tab and Desk2D says why.
 */

export interface OpenedTabLike {
  sourceFileName?: string;
  /** Fingerprint of the bytes the tab was opened from (see `fileFingerprint`); absent when unknown. */
  openedContentHash?: string;
  /** A new drawing never opened from or saved to a file: its name is only the name its first save will get. */
  newDrawing?: boolean;
}

export type OpenDuplicate =
  | { kind: 'same'; index: number }
  | { kind: 'differs'; index: number }
  | { kind: 'unknown'; index: number };

const CHUNK_BYTES = 4 << 20;

/**
 * Only files up to this size are fingerprinted before they open: the same 12 MiB at which a DXF read shows its
 * progress banner and Cancel at once. A larger file must never be read in full before the user has been asked
 * (1 GiB DXF confirmation) or can cancel, so it gets no fingerprint and a same-name tab counts as "unknown".
 */
export const FINGERPRINT_MAX_BYTES = 12 * 1024 * 1024;

function hex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * SHA-256 fingerprint of a file's bytes, read 4 MiB at a time so a large drawing is never held twice in memory.
 * Returns null when the browser cannot hash, the file cannot be read or it is larger than FINGERPRINT_MAX_BYTES.
 */
export async function fileFingerprint(file: Blob): Promise<string | null> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof file?.slice !== 'function' || !(file.size <= FINGERPRINT_MAX_BYTES)) return null;
  try {
    const parts: string[] = [];
    for (let offset = 0; offset < file.size || offset === 0; offset += CHUNK_BYTES) {
      const chunk = await file.slice(offset, Math.min(file.size, offset + CHUNK_BYTES)).arrayBuffer();
      parts.push(hex(await subtle.digest('SHA-256', chunk)));
      if (file.size === 0) break;
    }
    const joined = new TextEncoder().encode(parts.join(''));
    return `${file.size}:${hex(await subtle.digest('SHA-256', joined))}`;
  } catch {
    return null;
  }
}

/** Drawing files that open into a tab of their own name. Templates make a new drawing each time. */
export function opensAsOwnTab(fileName: string): boolean {
  return /\.(dwg|dxf|f2d|json|pdf|ai|svg)$/i.test(fileName);
}

/**
 * Compare an opened file with the open tabs. A tab with the same name and the same bytes wins over one that
 * only shares the name. A new drawing that was never a file is no copy of anything, whatever its name. Returns
 * null when no open tab has that name.
 */
export function findOpenDuplicate(
  tabs: readonly OpenedTabLike[],
  fileName: string,
  fingerprint: string | null,
): OpenDuplicate | null {
  if (!opensAsOwnTab(fileName)) return null;
  const name = fileName.trim().toLowerCase();
  let differs = -1;
  let unknown = -1;
  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i];
    if (tab.newDrawing || !tab.sourceFileName || tab.sourceFileName.trim().toLowerCase() !== name) continue;
    if (fingerprint && tab.openedContentHash) {
      if (tab.openedContentHash === fingerprint) return { kind: 'same', index: i };
      if (differs < 0) differs = i;
    } else if (unknown < 0) {
      unknown = i;
    }
  }
  if (unknown >= 0) return { kind: 'unknown', index: unknown };
  if (differs >= 0) return { kind: 'differs', index: differs };
  return null;
}
