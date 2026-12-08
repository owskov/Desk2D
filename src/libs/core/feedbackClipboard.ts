/**
 * Pure, zero-dependency clipboard image extraction & filename helpers for the
 * Desk2D feedback flow (Ctrl+V screen snip paste and async Clipboard API fallback).
 */

export const MAX_FEEDBACK_EXTRA_FILES = 4;

const MIME_TO_EXT: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/bmp': '.bmp',
  'image/x-ms-bmp': '.bmp',
  'image/svg+xml': '.svg',
};

const PREVIEWABLE_IMAGE_EXT_TO_MIME: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
};

const PREFERRED_ASYNC_IMAGE_MIMES = [
  'image/png',
  'image/webp',
  'image/jpeg',
  'image/jpg',
  'image/gif',
  'image/bmp',
];

export interface ClipboardItemEntryLike {
  kind: string;
  type: string;
  getAsFile: () => File | null;
}

export interface ClipboardDataLike {
  items?: ArrayLike<ClipboardItemEntryLike> | null;
  files?: ArrayLike<File> | null;
}

export interface AsyncClipboardItemLike {
  types: readonly string[];
  getType: (type: string) => Promise<Blob>;
}

export interface AsyncClipboardLike {
  read?: () => Promise<readonly AsyncClipboardItemLike[]>;
}

export interface AsyncClipboardReadResult {
  files: File[];
  error?: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function extensionForImageMime(mimeType: string): string {
  const normalized = String(mimeType || '').split(';')[0].trim().toLowerCase();
  if (MIME_TO_EXT[normalized]) return MIME_TO_EXT[normalized];
  if (normalized.startsWith('image/')) {
    const sub = normalized.slice('image/'.length);
    if (/^[a-z0-9]{2,5}$/.test(sub)) return `.${sub}`;
  }
  return '.png';
}

export function guessPreviewImageMime(fileName: string, explicitMime?: string): string | null {
  const normMime = String(explicitMime || '').split(';')[0].trim().toLowerCase();
  if (normMime && Object.values(PREVIEWABLE_IMAGE_EXT_TO_MIME).includes(normMime)) {
    return normMime;
  }
  const lower = String(fileName || '').toLowerCase();
  const dot = lower.lastIndexOf('.');
  if (dot <= 0) return null;
  const ext = lower.slice(dot);
  return PREVIEWABLE_IMAGE_EXT_TO_MIME[ext] ?? null;
}

export function isPreviewableImageFile(fileName: string, explicitMime?: string): boolean {
  return guessPreviewImageMime(fileName, explicitMime) !== null;
}

/**
 * Generate a clean, privacy-safe timestamped filename (e.g. `pasted-screenshot-20261208-134012.png`),
 * deduped case-insensitively with `-2`, `-3`, ... when multiple screenshots are pasted in the same second.
 */
export function formatPastedScreenshotName(
  mimeType: string,
  existingNames: Iterable<string> = [],
  now: Date = new Date(),
): string {
  const ext = extensionForImageMime(mimeType);
  const stamp =
    `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-` +
    `${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  const base = `pasted-screenshot-${stamp}`;
  const taken = new Set<string>();
  for (const name of existingNames) {
    taken.add(String(name || '').toLowerCase());
  }
  let candidate = `${base}${ext}`;
  let suffix = 2;
  while (taken.has(candidate.toLowerCase())) {
    candidate = `${base}-${suffix}${ext}`;
    suffix++;
  }
  return candidate;
}

function wrapPastedBlobAsFile(blob: Blob, name: string, mimeType: string): File {
  const cleanType = String(mimeType || blob.type || 'image/png').split(';')[0].trim().toLowerCase();
  if (typeof File === 'function') {
    return new File([blob], name, { type: cleanType });
  }
  // Minimal fallback for runtimes without global File constructor
  return Object.assign(blob, { name, lastModified: Date.now() }) as unknown as File;
}

/**
 * Extract clipboard image files from a `paste` event's `clipboardData`.
 * Returns an empty array when the clipboard contains only text/non-image data so
 * normal text pasting into textareas/inputs is never intercepted.
 */
export function extractClipboardImageFiles(
  clipboardData: ClipboardDataLike | null | undefined,
  existingNames: Iterable<string> = [],
  now: Date = new Date(),
): File[] {
  if (!clipboardData) return [];

  const taken = new Set<string>();
  for (const name of existingNames) {
    taken.add(String(name || '').toLowerCase());
  }

  const out: File[] = [];
  const items = clipboardData.items;
  if (items && items.length > 0) {
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || item.kind !== 'file') continue;
      const mime = String(item.type || '').trim().toLowerCase();
      if (!mime.startsWith('image/')) continue;
      const file = item.getAsFile();
      if (!file) continue;
      const resolvedMime = mime || String(file.type || 'image/png').toLowerCase();
      const cleanName = formatPastedScreenshotName(resolvedMime, taken, now);
      taken.add(cleanName.toLowerCase());
      out.push(wrapPastedBlobAsFile(file, cleanName, resolvedMime));
    }
    return out;
  }

  // Fallback only when clipboardData.items is unavailable/empty (e.g. synthetic or legacy events)
  const files = clipboardData.files;
  if (files && files.length > 0) {
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (!file) continue;
      const mime = String(file.type || '').trim().toLowerCase();
      if (!mime.startsWith('image/')) continue;
      const cleanName = formatPastedScreenshotName(mime, taken, now);
      taken.add(cleanName.toLowerCase());
      out.push(wrapPastedBlobAsFile(file, cleanName, mime));
    }
  }
  return out;
}

/**
 * Read screenshot image(s) via the async Clipboard API (`navigator.clipboard.read()`),
 * returning a helpful user-facing fallback hint when unsupported, empty, or permission-denied.
 */
export async function readClipboardImagesViaAsyncApi(
  clipboard: AsyncClipboardLike | null | undefined,
  existingNames: Iterable<string> = [],
  now: Date = new Date(),
): Promise<AsyncClipboardReadResult> {
  if (!clipboard || typeof clipboard.read !== 'function') {
    return {
      files: [],
      error: 'Clipboard button is unavailable in this browser — press Ctrl+V anywhere in this dialog to paste a screenshot.',
    };
  }

  let items: readonly AsyncClipboardItemLike[];
  try {
    items = await clipboard.read();
  } catch {
    return {
      files: [],
      error: 'Clipboard access was blocked — press Ctrl+V anywhere in this dialog to paste your screenshot instead.',
    };
  }

  const taken = new Set<string>();
  for (const name of existingNames) {
    taken.add(String(name || '').toLowerCase());
  }

  const files: File[] = [];
  for (const item of items) {
    const types = Array.isArray(item?.types) ? item.types : [];
    const normalizedMap = new Map<string, string>();
    for (const t of types) {
      const norm = String(t || '').split(';')[0].trim().toLowerCase();
      if (norm.startsWith('image/') && !normalizedMap.has(norm)) {
        normalizedMap.set(norm, t);
      }
    }
    if (normalizedMap.size === 0) continue;

    let chosenNorm: string | null = null;
    for (const pref of PREFERRED_ASYNC_IMAGE_MIMES) {
      if (normalizedMap.has(pref)) {
        chosenNorm = pref;
        break;
      }
    }
    if (!chosenNorm) {
      chosenNorm = normalizedMap.keys().next().value ?? null;
    }
    if (!chosenNorm) continue;

    const rawType = normalizedMap.get(chosenNorm)!;
    try {
      const blob = await item.getType(rawType);
      if (!blob) continue;
      const cleanName = formatPastedScreenshotName(chosenNorm, taken, now);
      taken.add(cleanName.toLowerCase());
      files.push(wrapPastedBlobAsFile(blob, cleanName, chosenNorm));
    } catch {
      // Ignore unreadable individual clipboard item and continue
    }
  }

  if (files.length === 0) {
    return {
      files: [],
      error: 'No image found on the clipboard. Take a screenshot first (e.g. Win+Shift+S), then press Ctrl+V.',
    };
  }

  return { files };
}
