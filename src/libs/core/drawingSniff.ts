/**
 * What an opened file holds, read from its first bytes rather than its name (gns-importfejl-01). A drawing that was
 * renamed or saved with the wrong extension still opens, and one that cannot is named with a reason.
 */

/** An AutoCAD binary DWG: `AC10` followed by two digits (R9–R2024). */
export function looksLikeBinaryDwg(bytes: Uint8Array): boolean {
  return bytes.length >= 6 &&
    bytes[0] === 0x41 && bytes[1] === 0x43 && bytes[2] === 0x31 && bytes[3] === 0x30 &&
    bytes[4] >= 0x30 && bytes[4] <= 0x39 && bytes[5] >= 0x30 && bytes[5] <= 0x39;
}

const BINARY_DXF = 'AutoCAD Binary DXF';

/**
 * An ASCII or binary DXF: the binary sentinel, or (after an optional UTF-8 BOM and blank space) a first group code
 * `0` (normally `0 SECTION`) or `999` (a comment). The first 256 bytes are enough.
 */
export function looksLikeDxf(bytes: Uint8Array): boolean {
  const start = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  let head = '';
  for (let i = start; i < Math.min(bytes.length, start + 256); i++) head += String.fromCharCode(bytes[i]);
  // Only the first group code is required, so a cut-off DXF is still read as DXF and reported as incomplete.
  return head.startsWith(BINARY_DXF) || /^\s*(?:0|999)[ \t]*\r?\n/.test(head);
}

/**
 * Text of a Desk2D drawing or template (.f2d, .json, .f2dt, JSON .dwt). UTF-8 with or without a BOM, and UTF-16 with
 * a BOM or without one (a JSON file starts with an ASCII character, so every other byte is 0), as Notepad and
 * PowerShell can write it.
 */
export function decodeDrawingText(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  if (bytes.length >= 4 && bytes.length % 2 === 0) {
    if (bytes[0] !== 0 && bytes[1] === 0 && bytes[2] !== 0 && bytes[3] === 0) return new TextDecoder('utf-16le').decode(bytes);
    if (bytes[0] === 0 && bytes[1] !== 0 && bytes[2] === 0 && bytes[3] !== 0) return new TextDecoder('utf-16be').decode(bytes);
  }
  return new TextDecoder().decode(bytes);
}

/** A UTF-16 text file with a BOM as UTF-8 bytes with a BOM, so a DXF reader takes it as Unicode; otherwise null. */
export function utf16ToUtf8(bytes: Uint8Array): Uint8Array | null {
  const bom = bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff));
  if (!bom) return null;
  const text = new TextEncoder().encode(decodeDrawingText(bytes));
  const out = new Uint8Array(text.length + 3);
  out.set([0xef, 0xbb, 0xbf]);
  out.set(text, 3);
  return out;
}
