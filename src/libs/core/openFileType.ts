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

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function classifyOpenFile(name: string): OpenFileKind {
  const ext = extensionOf(name);
  if (OPENABLE_EXTENSIONS.has(ext)) return 'supported';
  return ext === 'zip' ? 'zip' : 'unsupported';
}

/** 3D model and BIM exchange formats (for example a STEP part or an IFC plan): the user needs a 2D export. */
const MODEL_3D_EXTENSIONS: ReadonlySet<string> = new Set([
  'step', 'stp', 'iges', 'igs', 'ifc', 'stl', 'obj', '3dm', 'skp', 'sat', 'x_t', 'x_b', 'jt', '3mf',
  'fbx', 'glb', 'gltf', 'sldprt', 'sldasm', 'ipt', 'iam', 'catpart', 'catproduct', 'f3d', 'rvt', 'rfa',
]);

/** Plot (printer and plotter) files such as HPGL: they hold pen moves, not a drawing to edit. */
const PLOT_EXTENSIONS: ReadonlySet<string> = new Set(['plt', 'hpgl', 'hpg', 'hgl', 'plo', 'prn']);

/** Which next step to suggest for a refused file. */
export type RefusedFileKind = 'zip' | 'model3d' | 'plot' | 'dgn' | 'script' | 'other';

/** Script files: run from the Script Console, never by opening them. */
const SCRIPT_EXTENSIONS: ReadonlySet<string> = new Set(['lsp', 'scr', 'js', 'fas', 'vlx', 'mnl']);

export function refusedFileKind(name: string): RefusedFileKind {
  const ext = extensionOf(name);
  if (ext === 'zip') return 'zip';
  if (ext === 'dgn') return 'dgn';
  if (MODEL_3D_EXTENSIONS.has(ext)) return 'model3d';
  if (SCRIPT_EXTENSIONS.has(ext)) return 'script';
  return PLOT_EXTENSIONS.has(ext) ? 'plot' : 'other';
}

/**
 * The notice lists each file once: a new attempt for the same file replaces its earlier line
 * (#F-040: the notice stays until it is dismissed, so it must not grow with repeats).
 */
export function withOpenProblem<T extends { name: string }>(list: readonly T[], item: T): T[] {
  return [...list.filter(x => x.name !== item.name), item];
}
