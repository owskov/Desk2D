/**
 * Text of a loaded .scr, .lsp or .js file in the encoding its editor saved it with (gns-scripts-01):
 * UTF-8 with or without a BOM, UTF-16 with a BOM (Notepad's "Unicode"), and otherwise Windows-1252, the "ANSI"
 * encoding older CAD scripts with æ, ø, å, ü or ° are usually saved in. A BOM is never part of the text.
 */
export function decodeScriptFile(input: ArrayBuffer | Uint8Array): string {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    // Not valid UTF-8, so not written as UTF-8: read the single-byte Windows encoding instead of showing �.
    return new TextDecoder('windows-1252').decode(bytes);
  }
}
