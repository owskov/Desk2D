/**
 * Which files File → Open and drag-and-drop can read. Anything else is refused up front with a clear
 * message instead of being handed to the .f2d (JSON) reader, which only produced a raw parser error.
 */

/** Extensions the open path reads (drawings, templates, vector/PDF imports and raster images). */
const OPENABLE_EXTENSIONS: ReadonlySet<string> = new Set([
  'dwg', 'dxf', 'dwt', 'f2d', 'f2dt', 'json', 'pdf', 'ai', 'svg',
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp',
]);

/** Shown to the user. `.json` is left out on purpose: it is only a legacy name for .f2d. */
export const OPENABLE_FILE_TYPES_LABEL = '.dwg, .dxf, .dwt, .f2d, .f2dt, .pdf, .ai, .svg, .png, .jpg, .webp, .gif, .bmp';

export type OpenFileKind = 'supported' | 'zip' | 'unsupported';

export function classifyOpenFile(name: string): OpenFileKind {
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
  if (OPENABLE_EXTENSIONS.has(ext)) return 'supported';
  return ext === 'zip' ? 'zip' : 'unsupported';
}
