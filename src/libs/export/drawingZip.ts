import { extractZipEntry, indexZipDirectory, type ZipDirectoryEntry } from './dataLinkOps';

/**
 * Open a ZIP of drawings (skabelon-indgange-01): the ZIP Save All and Batch Export make, so the user can open
 * the work again from the one file they downloaded. Only drawings come out of it (.dwg, .dxf, .f2d), each in
 * its own tab. A ZIP that is damaged, password-protected, very large, or that names a path outside its own
 * folder is refused as a whole, before anything opens. Uses the app's own ZIP reader (no extra package).
 */

/** Largest ZIP file read at all. */
export const MAX_DRAWING_ZIP_BYTES = 256 * 1024 * 1024;
/**
 * Largest unpacked size of all drawings in one ZIP together (and of one drawing): 402,653,184 bytes (#315). Every
 * drawing opens in its own tab at once, so this is the largest sum measured to open, save and reopen with room to
 * spare in a browser tab; the target of 524,288,000 bytes left too little memory for dense drawings.
 */
export const MAX_DRAWING_ZIP_UNPACKED_BYTES = 384 * 1024 * 1024;

/** `too-large`: the ZIP file itself; `unpacked-too-large`: its drawings together once unpacked. */
export type DrawingZipProblem = 'corrupt' | 'encrypted' | 'too-large' | 'unpacked-too-large' | 'unsafe-path' | 'no-drawings';

export class DrawingZipError extends Error {
  constructor(readonly problem: DrawingZipProblem, readonly detail = '') {
    super(`Drawing ZIP refused (${problem})${detail ? `: ${detail}` : ''}.`);
    this.name = 'DrawingZipError';
  }
}

export interface DrawingZipContents {
  /** The drawings, in the order they are stored in the ZIP; `name` is the file name without folders. */
  drawings: Array<{ name: string; bytes: Uint8Array }>;
  /** Files in the ZIP that are not drawings and were left out (names without folders). */
  skipped: string[];
}

const DRAWING_IN_ZIP = /\.(dwg|dxf|f2d)$/i;

export function isZipFileName(name: string): boolean {
  return /\.zip$/i.test(name);
}

/** True when the entry name could land outside the folder the ZIP is unpacked into. */
export function isUnsafeZipPath(name: string): boolean {
  if (!name || name.includes('\0')) return true;
  if (/^[\\/]/.test(name) || /^[a-zA-Z]:/.test(name)) return true;
  return name.split(/[\\/]/).some((part) => part === '..');
}

function baseNameOf(name: string): string {
  const parts = name.split(/[\\/]/);
  return parts[parts.length - 1];
}

/** Reads the drawings in a ZIP, or throws `DrawingZipError` saying why the ZIP is refused. */
export function readDrawingZip(bytes: Uint8Array): DrawingZipContents {
  if (bytes.byteLength > MAX_DRAWING_ZIP_BYTES) throw new DrawingZipError('too-large');
  let dir: ZipDirectoryEntry[] | null;
  try {
    dir = indexZipDirectory(bytes, MAX_DRAWING_ZIP_BYTES);
  } catch (err) {
    // Only the entry limit throws here: a ZIP with more files than any Desk2D package has.
    throw new DrawingZipError('too-large', (err as Error).message);
  }
  if (!dir) throw new DrawingZipError('corrupt');

  // Every name and flag is checked before a single byte is unpacked, so a refused ZIP opens nothing.
  const unsafe = dir.find((e) => isUnsafeZipPath(e.name));
  if (unsafe) throw new DrawingZipError('unsafe-path', unsafe.name);
  if (dir.some((e) => (e.flags & 0x01) !== 0)) throw new DrawingZipError('encrypted');

  const files = dir.filter((e) => !/[\\/]$/.test(e.name));
  const wanted = files.filter((e) => DRAWING_IN_ZIP.test(e.name));
  const skipped = files.filter((e) => !DRAWING_IN_ZIP.test(e.name)).map((e) => baseNameOf(e.name));
  if (wanted.length === 0) throw new DrawingZipError('no-drawings');

  let declared = 0;
  for (const e of wanted) {
    // 0xFFFFFFFF marks a ZIP64 size: far beyond anything opened here.
    if (e.uncompSize === 0xffffffff || e.compSize === 0xffffffff) throw new DrawingZipError('unpacked-too-large');
    declared += e.uncompSize;
  }
  if (declared > MAX_DRAWING_ZIP_UNPACKED_BYTES) throw new DrawingZipError('unpacked-too-large');

  const budget = { remaining: MAX_DRAWING_ZIP_UNPACKED_BYTES };
  const drawings: DrawingZipContents['drawings'] = [];
  for (const e of wanted) {
    try {
      drawings.push({ name: baseNameOf(e.name), bytes: extractZipEntry(bytes, e, budget, MAX_DRAWING_ZIP_UNPACKED_BYTES) });
    } catch (err) {
      const message = (err as Error).message;
      if (/encrypted/.test(message)) throw new DrawingZipError('encrypted');
      throw new DrawingZipError('corrupt', message);
    }
  }
  return { drawings, skipped };
}
