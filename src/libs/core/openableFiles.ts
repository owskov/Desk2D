import { trBi, type AppLanguage } from './i18n';

/** File types File > Open and drag & drop can open (drawings, templates, projects and raster images to attach). */
export const OPENABLE_FILE_EXTENSIONS: ReadonlySet<string> = new Set([
  '.dwg', '.dxf', '.pdf', '.ai', '.svg', '.dwt', '.f2dt', '.f2d', '.json',
  '.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp',
]);

/**
 * What to tell the user when a file has a type Desk2D cannot open (for example an IFC export from a plan
 * generator), or `null` when Desk2D can try to open it. Files without an extension are left to the project reader.
 */
export function unsupportedOpenFileMessage(fileName: string, lang: AppLanguage): string | null {
  const ext = /\.[^./\\]+$/.exec(fileName.toLowerCase())?.[0];
  if (!ext || OPENABLE_FILE_EXTENSIONS.has(ext)) return null;
  const kind = ext.slice(1).toUpperCase();
  return trBi(
    `Desk2D can't open ${kind} files ("${fileName}"). Export the drawing as DXF, DWG, PDF or SVG from the program that made it, and open that file.`,
    `Desk2D kan ikke åbne ${kind}-filer ("${fileName}"). Eksportér tegningen som DXF, DWG, PDF eller SVG fra det program, der lavede den, og åbn den fil.`,
    lang,
  );
}
