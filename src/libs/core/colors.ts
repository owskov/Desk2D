import { CadDocument, CadEntity, Layer, LayoutConfig, LinetypeName, NamedPlotStyleEntry, PlotStyleEntry } from './types';
import { tableNameKey } from './tableNames';

/**
 * Standard AutoCAD Color Index (ACI) primary + extended colors.
 * Written from scratch for DXF interoperability.
 */
export const ACI_STANDARD_COLORS: Record<number, string> = {
  1: '#ff3b30', // Red
  2: '#ffcc00', // Yellow
  3: '#34c759', // Green
  4: '#32d2f2', // Cyan
  5: '#3b82f6', // Blue
  6: '#d946ef', // Magenta
  7: '#e6edf3', // White/Black adaptive
  8: '#8b949e', // Dark Gray
  9: '#c9d1d9', // Light Gray
  10: '#ff0000',
  20: '#ff3f00',
  30: '#ff7f00', // Orange
  40: '#ffbf00',
  50: '#ffff00',
  60: '#bfff00',
  70: '#7fff00',
  80: '#3fff00',
  90: '#00ff00',
  100: '#00ff3f',
  110: '#00ff7f',
  120: '#00ffbf',
  130: '#00ffff',
  140: '#00bfff',
  150: '#007fff',
  160: '#003fff',
  170: '#0000ff',
  180: '#3f00ff',
  190: '#7f00ff',
  200: '#bf00ff',
  210: '#ff00ff',
  220: '#ff00bf',
  230: '#ff007f',
  240: '#ff003f',
  250: '#333333',
  251: '#505050',
  252: '#696969',
  253: '#828282',
  254: '#bebebe',
  255: '#ffffff',
};

/** `nameDa` is the Danish label shown in the Properties color picker. */
export const CAD_SWATCH_PALETTE: Array<{ name: string; nameDa: string; hex: string; aci: number }> = [
  { name: 'White/Default', nameDa: 'Hvid/standard', hex: '#e6edf3', aci: 7 },
  { name: 'Red', nameDa: 'Rød', hex: '#ff3b30', aci: 1 },
  { name: 'Orange', nameDa: 'Orange', hex: '#f97316', aci: 30 },
  { name: 'Yellow', nameDa: 'Gul', hex: '#facc15', aci: 2 },
  { name: 'Green', nameDa: 'Grøn', hex: '#4ade80', aci: 3 },
  { name: 'Cyan', nameDa: 'Cyan', hex: '#38bdf8', aci: 4 },
  { name: 'Blue', nameDa: 'Blå', hex: '#3b82f6', aci: 5 },
  { name: 'Violet', nameDa: 'Violet', hex: '#a78bfa', aci: 190 },
  { name: 'Magenta', nameDa: 'Magenta', hex: '#e879f9', aci: 6 },
  { name: 'Gray', nameDa: 'Grå', hex: '#94a3b8', aci: 8 },
  { name: 'Light Gray', nameDa: 'Lysegrå', hex: '#cbd5e1', aci: 9 },
  { name: 'Dark Slate', nameDa: 'Mørk skifergrå', hex: '#64748b', aci: 252 },
];

export function aciToHex(aci: number): string {
  const n = Math.abs(Math.round(aci));
  if (ACI_STANDARD_COLORS[n]) return ACI_STANDARD_COLORS[n];
  if (n >= 10 && n <= 249) {
    // AutoCAD official ACI ramp for 10..249: even subs are saturated, odd subs are 50%-white pastel tints!
    const hueIndex = Math.floor((n - 10) / 10); // 0..23 (15° hue steps starting at 0° red)
    const hue = (hueIndex * 15) % 360;
    const sub = (n - 10) % 10;
    const satTable = [1.0, 1.0, 1.0, 0.55, 1.0, 0.55, 1.0, 0.55, 1.0, 0.55];
    const lightTable = [0.5, 0.75, 0.4, 0.62, 0.3, 0.46, 0.22, 0.34, 0.15, 0.23];
    return hslToHex(hue, satTable[sub] ?? 1.0, lightTable[sub] ?? 0.5);
  }
  return '#e6edf3';
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  if (clean.length === 3) {
    return [
      parseInt(clean[0] + clean[0], 16),
      parseInt(clean[1] + clean[1], 16),
      parseInt(clean[2] + clean[2], 16),
    ];
  }
  const n = parseInt(clean.slice(0, 6), 16);
  if (Number.isNaN(n)) return [230, 237, 243];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

let _aciRgbTable: Array<{ aci: number; r: number; g: number; b: number }> | null = null;
function getAciRgbTable(): Array<{ aci: number; r: number; g: number; b: number }> {
  if (_aciRgbTable) return _aciRgbTable;
  const table: Array<{ aci: number; r: number; g: number; b: number }> = [];
  // Search full ACI 1..254 range (intentionally excluding 255 pure white so near-white maps to
  // ACI 7 adaptive white/black rather than plotting white-on-white!)
  for (let aci = 1; aci <= 254; aci++) {
    const [r, g, b] = hexToRgb(aciToHex(aci));
    table.push({ aci, r, g, b });
  }
  _aciRgbTable = table;
  return table;
}

/** A neutral near-white that DXF export writes as colour 7 (and the screen shows as colour 7 on the light canvas). */
function isNearWhiteRgb(r: number, g: number, b: number, spread: number): boolean {
  return r >= 220 && g >= 220 && b >= 220 && spread <= 22;
}

/** A neutral near-black that DXF export writes as colour 7 (and the screen shows as colour 7 on the dark canvas). */
function isNearBlackRgb(r: number, g: number, b: number, spread: number): boolean {
  return r <= 28 && g <= 28 && b <= 28 && spread <= 15;
}

export function hexToClosestAci(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  const spread = Math.max(r, g, b) - Math.min(r, g, b);
  // Near-white and near-black neutral foreground colors map cleanly to ACI 7 (adaptive white/black)
  // rather than ACI 255 (white-on-white) or ACI 18 (dark red)!
  if (isNearWhiteRgb(r, g, b, spread) || isNearBlackRgb(r, g, b, spread)) {
    return 7;
  }
  let bestAci = 7;
  let bestD = Infinity;
  for (const entry of getAciRgbTable()) {
    const d = (r - entry.r) ** 2 + (g - entry.g) ** 2 + (b - entry.b) ** 2;
    if (d < bestD) {
      bestD = d;
      bestAci = entry.aci;
    }
  }
  return bestAci;
}

/** Reuse the source index while it still matches the layer's current colour. */
export function layerColorAci(layer: Layer): number {
  const { color, colorAci, sourceTrueColor } = layer;
  return colorAci !== undefined && Number.isInteger(colorAci) && colorAci >= 1 && colorAci <= 255 &&
    (sourceTrueColor ?? aciToHex(colorAci)).toLowerCase() === color.toLowerCase()
    ? colorAci
    : hexToClosestAci(color);
}

export function hexToDxfTrueColor(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return (r << 16) | (g << 8) | b;
}

export function dxfTrueColorToHex(val: number): string {
  const r = (val >> 16) & 255;
  const g = (val >> 8) & 255;
  const b = val & 255;
  return '#' + [r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('');
}

function hslToHex(h: number, s: number, l: number): string {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    const color = l - a * Math.max(Math.min(k - 3, 9 - k, 1), -1);
    return Math.round(255 * color)
      .toString(16)
      .padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`;
}

/**
 * Dash definitions in screen/paper mm units (scaled by LTSCALE).
 */
export const LINETYPE_DASHES: Record<Exclude<LinetypeName, 'BYLAYER'>, number[]> = {
  CONTINUOUS: [],
  DASHED: [12, 6],
  DASHED2: [6, 3],
  CENTER: [24, 5, 5, 5],
  CENTER2: [14, 3.5, 3.5, 3.5],
  HIDDEN: [6, 4],
  PHANTOM: [24, 4, 4, 4, 4, 4],
  DOT: [1.5, 4.5],
  DASHDOT: [12, 4, 1.5, 4],
  BORDER: [14, 4, 14, 4, 1.5, 4],
  DIVIDE: [14, 4, 1.5, 4, 1.5, 4],
};

export const ALL_LINETYPES: Exclude<LinetypeName, 'BYLAYER'>[] = [
  'CONTINUOUS',
  'DASHED',
  'DASHED2',
  'CENTER',
  'CENTER2',
  'HIDDEN',
  'PHANTOM',
  'DOT',
  'DASHDOT',
  'BORDER',
  'DIVIDE',
];

export const STANDARD_LINEWEIGHTS = [0.09, 0.13, 0.18, 0.25, 0.35, 0.5, 0.7, 1.0, 1.4, 2.0];

/**
 * The lineweights a list offers for `value` (mm): the standard ones, plus `value` in its place by size when a file
 * gave another (0.05, 0.30, 0.53 …), so the list shows the object's or layer's own value and leaves it as it is.
 * ByLayer, ByBlock and Default (negative) and anything not a lineweight add nothing.
 */
export function lineweightChoices(value: unknown): number[] {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 10 || STANDARD_LINEWEIGHTS.includes(value)) {
    return STANDARD_LINEWEIGHTS;
  }
  return [...STANDARD_LINEWEIGHTS, value].sort((a, b) => a - b);
}

/** An object's lineweight that follows its layer (DXF 370 = -1, DWG 29). */
export const LINEWEIGHT_BYLAYER = -1;
/** An object's lineweight that follows the block copy it is drawn in (DXF -2, DWG 30). */
export const LINEWEIGHT_BYBLOCK = -2;
/** An object's lineweight Default (DXF -3, DWG 31), drawn with `DEFAULT_LINEWEIGHT_MM`. */
export const LINEWEIGHT_DEFAULT = -3;
/** The Default lineweight ($LWDEFAULT), also used for ByBlock outside a block. */
export const DEFAULT_LINEWEIGHT_MM = 0.25;

const layerMapCache = new WeakMap<
  CadDocument['layers'],
  {
    len: number;
    map: Map<string, CadDocument['layers'][number]>;
    exact: Map<string, CadDocument['layers'][number]>;
  }
>();

function getLayerMaps(doc: CadDocument): {
  map: Map<string, CadDocument['layers'][number]>;
  exact: Map<string, CadDocument['layers'][number]>;
} {
  const layers = doc.layers;
  const cached = layerMapCache.get(layers);
  if (cached && cached.len === layers.length) {
    return cached;
  }
  const map = new Map<string, CadDocument['layers'][number]>();
  const exact = new Map<string, CadDocument['layers'][number]>();
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    if (!exact.has(l.name)) exact.set(l.name, l);
    const k = l.name.toLowerCase();
    if (!map.has(k)) map.set(k, l);
  }
  const entry = { len: layers.length, map, exact };
  layerMapCache.set(layers, entry);
  return entry;
}

/** O(1) case-insensitive Layer lookup map cached per `doc.layers` array (safe under in-place layer mutations). */
export function getLayerMap(doc: CadDocument): Map<string, CadDocument['layers'][number]> {
  return getLayerMaps(doc).map;
}

/** O(1) exact-spelling Layer lookup map cached per `doc.layers` array (avoids `toLowerCase()` on hot paths). */
export function getLayerExactMap(doc: CadDocument): Map<string, CadDocument['layers'][number]> {
  return getLayerMaps(doc).exact;
}

export function getLayer(doc: CadDocument, name: string) {
  const { exact, map } = getLayerMaps(doc);
  const exactHit = exact.get(name);
  if (exactHit && exactHit.name === name) return exactHit;
  const lower = name.toLowerCase();
  const hit = map.get(lower);
  if (hit && hit.name.toLowerCase() === lower) return hit;
  for (let i = 0; i < doc.layers.length; i++) {
    if (doc.layers[i].name.toLowerCase() === lower) {
      layerMapCache.delete(doc.layers);
      return doc.layers[i];
    }
  }
  return doc.layers[0];
}

/**
 * Spells every layer reference the way the layer table does: a line on "Walls" in a drawing whose table has "WALLS"
 * gets "WALLS". DXF names an object's layer as text (group 8), and other programs often write it in another letter
 * case than the LAYER table. Desk2D compares layer names without regard to case (`getLayer`), but a reference in a
 * second spelling was still shown as the wrong layer in Properties and missed by exact comparisons. Run once when a
 * drawing is read, so every later comparison sees one spelling. A reference whose exact spelling is a layer of its
 * own, or that matches no layer, is kept. Returns `doc` itself when nothing needs to change.
 */
export function withLayerTableSpelling(doc: CadDocument): CadDocument {
  const exact = new Set<string>();
  for (const layer of doc.layers) exact.add(layer.name);
  // The shared name key of RENAME (tableNames.ts): letter case, Unicode composition and the Turkish i never split a name.
  const byKey = new Map<string, string>();
  for (const layer of doc.layers) {
    const key = tableNameKey(layer.name);
    if (!byKey.has(key)) byKey.set(key, layer.name);
  }
  const spell = (name: string): string => (exact.has(name) ? name : byKey.get(tableNameKey(name)) ?? name);
  const fixEntity = (entity: CadEntity): CadEntity => {
    let next = entity;
    const layer = spell(entity.layer);
    if (layer !== entity.layer) next = { ...entity, layer } as CadEntity;
    if (next.type === 'insert' && next.attributeOverrides) {
      let changed = false;
      const overrides: NonNullable<typeof next.attributeOverrides> = {};
      for (const [tag, ov] of Object.entries(next.attributeOverrides)) {
        const ovLayer = ov?.layer === undefined ? undefined : spell(ov.layer);
        if (ov && ovLayer !== ov.layer) {
          overrides[tag] = { ...ov, layer: ovLayer };
          changed = true;
        } else overrides[tag] = ov;
      }
      if (changed) next = { ...next, attributeOverrides: overrides };
    }
    // An XREF's own objects keep their spelling: their layers are the referenced file's, not this table's, and its
    // layer settings are keyed by them ("Wall" and "WALL" in one XREF stay two layers, lag-navne-store-smaa-03).
    return next;
  };
  const fixList = (list: CadEntity[]): CadEntity[] => {
    let out: CadEntity[] | null = null;
    for (let i = 0; i < list.length; i++) {
      const next = fixEntity(list[i]);
      if (next !== list[i]) (out ??= list.slice())[i] = next;
    }
    return out ?? list;
  };
  const changedStrings = (names: string[]): string[] => {
    const next = names.map(spell);
    return next.some((n, i) => n !== names[i]) ? next : names;
  };

  let changed = false;
  const entities = fixList(doc.entities);
  if (entities !== doc.entities) changed = true;
  let blocks = doc.blocks;
  for (const [key, block] of Object.entries(doc.blocks)) {
    const ents = fixList(block.entities);
    const attDefs = block.attDefs?.some((a) => a.layer !== undefined && spell(a.layer) !== a.layer)
      ? block.attDefs.map((a) => (a.layer === undefined ? a : { ...a, layer: spell(a.layer) }))
      : block.attDefs;
    if (ents === block.entities && attDefs === block.attDefs) continue;
    if (blocks === doc.blocks) blocks = { ...doc.blocks };
    blocks[key] = { ...block, entities: ents, ...(attDefs !== undefined ? { attDefs } : {}) };
    changed = true;
  }
  const layouts = doc.layouts.map((layout) => {
    const paperEntities = layout.paperEntities && fixList(layout.paperEntities);
    let viewports = layout.viewports;
    if (viewports?.some((vp) => changedStrings(vp.frozenLayers) !== vp.frozenLayers)) {
      viewports = viewports.map((vp) => {
        const frozenLayers = changedStrings(vp.frozenLayers);
        return frozenLayers === vp.frozenLayers ? vp : { ...vp, frozenLayers };
      });
    }
    if (paperEntities === layout.paperEntities && viewports === layout.viewports) return layout;
    changed = true;
    return { ...layout, paperEntities, viewports };
  });
  const traces = doc.traces?.map((trace) => {
    const ents = fixList(trace.entities);
    if (ents === trace.entities) return trace;
    changed = true;
    return { ...trace, entities: ents };
  });
  const currentLayer = doc.currentLayer === undefined ? doc.currentLayer : spell(doc.currentLayer);
  if (currentLayer !== doc.currentLayer) changed = true;
  if (!changed) return doc;
  return { ...doc, entities, blocks, layouts, currentLayer, ...(traces !== undefined ? { traces } : {}) };
}

export function isEntityVisible(entity: CadEntity, doc: CadDocument): boolean {
  if (entity.visible === false) return false;
  const layer = getLayer(doc, entity.layer);
  if (!layer) return true;
  return layer.visible && !layer.frozen;
}

export function isEntityLocked(entity: CadEntity, doc: CadDocument): boolean {
  const layer = getLayer(doc, entity.layer);
  return layer ? layer.locked : false;
}

function rgbToHex(r: number, g: number, b: number): string {
  const c = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${c(r)}${c(g)}${c(b)}`;
}

function normalizeHexColor(hex: string): string {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex(r, g, b);
}

function colorLuma(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.299 * r + 0.587 * g + 0.114 * b;
}

/** Convert any hex color to luminance grayscale (`L = 0.299R + 0.587G + 0.114B`). */
export function toGrayscaleHex(hex: string): string {
  const l = colorLuma(hex);
  return rgbToHex(l, l, l);
}

/**
 * True for area-fill entities (`SOLID` hatches and `gradient` fills) that paint solid/shaded room or region
 * areas rather than strokes, text, or line hatch patterns (`ANSI31`, custom patterns, etc.).
 */
export function isAreaFillEntity(entity: CadEntity): boolean {
  return (entity.type === 'hatch' && entity.pattern === 'SOLID') || entity.type === 'gradient';
}

/**
 * True when an entity's resolved color means adaptive ACI 7 ("white on dark screen, black on white paper"),
 * rather than an explicit light surface color (ACI 254 `#bebebe`, ACI 255 `#ffffff`, TrueColor pastels, etc.).
 */
export function isAdaptiveColor7(
  entity: CadEntity,
  doc: CadDocument,
  parentColor?: string,
  parentIsColor7?: boolean,
): boolean {
  if (entity.color === 'BYBLOCK') {
    if (parentIsColor7 !== undefined) return parentIsColor7;
    if (parentColor !== undefined) return parentColor.trim().toLowerCase() === '#e6edf3';
  }
  if (entity.color === 'BYLAYER' || entity.color === 'BYBLOCK') {
    const layer = getLayer(doc, entity.layer);
    if (!layer) return true;
    const norm = layer.color.trim().toLowerCase();
    if (layer.sourceTrueColor && layer.sourceTrueColor.trim().toLowerCase() === norm) return false;
    if (layer.colorAci !== undefined) {
      if (layer.colorAci === 7 && (norm === '#e6edf3' || norm === '#ffffff')) return true;
      if (layer.colorAci !== 7 && aciToHex(layer.colorAci).toLowerCase() === norm) return false;
    }
    return norm === '#e6edf3';
  }
  if (entity.colorTrueColor) return false;
  const norm = entity.color.trim().toLowerCase();
  if (entity.colorAci !== undefined) {
    if (entity.colorAci === 7 && (norm === '#e6edf3' || norm === '#ffffff')) return true;
    if (entity.colorAci !== 7 && aciToHex(entity.colorAci).toLowerCase() === norm) return false;
  }
  return norm === '#e6edf3';
}

export function resolveEntityColor(
  entity: CadEntity,
  doc: CadDocument,
  theme: 'dark' | 'light' = 'dark',
  parentColor?: string,
  parentIsColor7?: boolean,
): string {
  let color: string;
  if (entity.color === 'BYBLOCK' && parentColor) {
    color = parentColor;
  } else if (entity.color === 'BYLAYER' || entity.color === 'BYBLOCK') {
    const layer = getLayer(doc, entity.layer);
    color = layer ? layer.color : '#e6edf3';
  } else {
    color = entity.color;
  }

  // AutoCAD adaptive dark/light contrast: keep light/pale strokes crisp on white paper & light canvas!
  // Solid area fills keep their lightness (only adaptive Color 7 turns dark on white paper).
  if (theme === 'light') {
    if (isAreaFillEntity(entity)) {
      return isAdaptiveColor7(entity, doc, parentColor, parentIsColor7) ? '#111827' : color;
    }
    const [r, g, b] = hexToRgb(color);
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    if (luma > 215) return '#111827';
    if (luma > 155) {
      // Darken bright yellows, greens, cyans while preserving their hue cleanly
      const scale = 128 / luma;
      return rgbToHex(Math.round(r * scale), Math.round(g * scale), Math.round(b * scale));
    }
  }
  return color;
}

/**
 * Model Space backgrounds that screen ink is held against: the lighter of the two dark pane colours and the darker of
 * the two light ones (`canvasRenderer` draws the active pane in #141820 / #f8fafc and the others in #10141c / #f1f5f9).
 */
export const SCREEN_CANVAS_BACKGROUND = { dark: '#141820', light: '#f1f5f9' } as const;
/** Least contrast (WCAG 2) of a drawing colour against the Model Space background on screen (sort-paa-moerkt-01). */
export const SCREEN_INK_MIN_CONTRAST = 3;
/** Adapted colours aim a little higher, so a rounded hex never ends up below the minimum. */
const SCREEN_INK_TARGET_CONTRAST = 3.2;
/**
 * Light canvas, saturated light colours: the darkest end of the band they are moved into, in OKLab lightness. A light
 * colour keeps more of its lightness, so its hue stays visible: pure yellow becomes dark gold, not black.
 */
const SCREEN_INK_LIGHT_BOTTOM = 0.3;
const SCREEN_INK_LIGHT_BOTTOM_CHROMA = 0.45;
/** The ends of the grey ramp sit this close to 3 : 1 (graatoner-laerred-01); the rounded hex still reaches 3 : 1. */
const SCREEN_INK_RAMP_CONTRAST = 3.01;
/** Dark canvas: saturated colours of at least this contrast are unchanged; darker ones are lifted below it in order. */
const SCREEN_INK_CHROMA_KNEE = 4.5;
/** OKLab chroma below which a colour follows the grey ramp in full, and above which not at all. */
const SCREEN_INK_GREY_CHROMA = 0.02;
const SCREEN_INK_COLOUR_CHROMA = 0.06;
/** Dark canvas: the share of its chroma that the darkest lifted saturated colour keeps (pure hues keep all of it). */
const SCREEN_INK_MUTE = 0.35;
const SCREEN_INK_CACHE_MAX = 4096;
const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

function linearChannel(v: number): number {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG 2 relative luminance of an sRGB colour (0 = black, 1 = white). */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b);
}

/** WCAG 2 contrast ratio of two colours, 1 … 21. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** sRGB hex → OKLCh (lightness 0 … 1, chroma, hue in radians). */
export function hexToOklch(hex: string): [number, number, number] {
  const [r8, g8, b8] = hexToRgb(hex);
  const r = linearChannel(r8), g = linearChannel(g8), b = linearChannel(b8);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), Math.atan2(B, A)];
}

/** OKLCh → linear sRGB, or null outside the sRGB gamut. */
function oklchToLinear(L: number, C: number, h: number): [number, number, number] | null {
  const A = C * Math.cos(h), B = C * Math.sin(h);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  const rgb: [number, number, number] = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return rgb.every((v) => v >= -1e-6 && v <= 1 + 1e-6) ? rgb : null;
}

/** The colour of lightness `L` and hue `h`, with chroma `C` or as much of it as sRGB holds there. */
function oklchToHex(L: number, C: number, h: number): string {
  let rgb = oklchToLinear(L, C, h);
  if (!rgb) {
    let lo = 0, hi = C;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (oklchToLinear(L, mid, h)) lo = mid;
      else hi = mid;
    }
    rgb = oklchToLinear(L, lo, h) ?? [L ** 3, L ** 3, L ** 3];
  }
  const enc = (v: number) => {
    const c = Math.max(0, Math.min(1, v));
    return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055));
  };
  return '#' + rgb.map((v) => enc(v).toString(16).padStart(2, '0')).join('');
}

/**
 * The colour of hue `h` and chroma `C` (or less) at relative luminance `target`, by bisection on lightness: at least
 * `target` when `atLeast` (dark canvas), at most `target` otherwise (light canvas), so the contrast is never short.
 */
function oklchAtLuminance(C: number, h: number, target: number, atLeast: boolean): string {
  const [lo, hi] = oklchAround(C, h, target);
  return atLeast ? hi : lo;
}

/** The two hex colours of hue `h` and chroma `C` (or less) just under and at or over relative luminance `target`. */
function oklchAround(C: number, h: number, target: number): [string, string] {
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (relativeLuminance(oklchToHex(mid, C, h)) < target) lo = mid;
    else hi = mid;
  }
  return [oklchToHex(lo, C, h), oklchToHex(hi, C, h)];
}

/** Log contrast of a luminance against black, ln((Y + 0.05) / 0.05): equal steps are equal WCAG ratios. */
const logContrast = (y: number) => Math.log((y + 0.05) / 0.05);
const fromLogContrast = (u: number) => 0.05 * Math.exp(u) - 0.05;

/** A rising curve through `points` (pairs of log contrast in the file and on screen), flat beyond its ends. */
function rampAt(points: ReadonlyArray<readonly [number, number]>, u: number): number {
  if (u <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [u0, v0] = points[i - 1];
    const [u1, v1] = points[i];
    if (u <= u1) return v0 + ((u - u0) / (u1 - u0)) * (v1 - v0);
  }
  return points[points.length - 1][1];
}

interface ScreenInkRamps { grey: Array<[number, number]>; colour: Array<[number, number]> }
const screenInkRamps: Partial<Record<'dark' | 'light', ScreenInkRamps>> = {};

/**
 * The grey ramp of each canvas (graatoner-laerred-01), built once. The steps are the drawing greys ACI 250-254, 8 and 9:
 * on the screen they keep their order from dark to light with the same WCAG ratio between neighbours (1.25 : 1),
 * so two greys that differ in the file never look alike, and every grey keeps 3 : 1 against the canvas.
 * - Dark canvas: 250 starts just above 3 : 1, 254 and lighter are unchanged.
 * - Light canvas: black to 250 are unchanged, 9 ends just above 3 : 1.
 * Near-black (dark) and near-white (light) are shown as colour 7 before the ramp is used.
 */
function screenInkRampsFor(theme: 'dark' | 'light'): ScreenInkRamps {
  const done = screenInkRamps[theme];
  if (done) return done;
  const bgY = relativeLuminance(SCREEN_CANVAS_BACKGROUND[theme]);
  const u = (hex: string) => logContrast(relativeLuminance(hex));
  const steps = [251, 252, 253, 8, 254, 9].map((aci) => u(ACI_STANDARD_COLORS[aci]));
  const u250 = u(ACI_STANDARD_COLORS[250]);
  let ramps: ScreenInkRamps;
  if (theme === 'dark') {
    const floor = logContrast(SCREEN_INK_RAMP_CONTRAST * (bgY + 0.05) - 0.05);
    const start = floor + 0.03; // between black and 250 there is only a sliver; near-black is colour 7 anyway
    const top = steps[4]; // 254
    const step = (top - start) / 5;
    const knee = logContrast(SCREEN_INK_CHROMA_KNEE * (bgY + 0.05) - 0.05);
    ramps = {
      grey: [[0, floor], [u250, start], ...steps.slice(0, 4).map((s, i) => [s, start + (i + 1) * step] as [number, number]),
        [top, top], [logContrast(1), logContrast(1)]],
      colour: [[0, floor], [knee, knee], [logContrast(1), logContrast(1)]],
    };
  } else {
    const ceil = logContrast((bgY + 0.05) / SCREEN_INK_RAMP_CONTRAST - 0.05);
    const end = ceil - 0.005; // 9; the few light greys above it share the last sliver up to 3 : 1
    const step = (end - u250) / 6;
    ramps = {
      grey: [[0, 0], [u250, u250], ...steps.map((s, i) => [s, u250 + (i + 1) * step] as [number, number]),
        [u('#dcdcdc'), ceil], [logContrast(1), ceil]],
      colour: [],
    };
  }
  screenInkRamps[theme] = ramps;
  return ramps;
}

/** Light canvas, saturated colours under 3 : 1 (sort-paa-moerkt-01): moved into a darker band of the same hue. */
function lightColourInk(hex: string, l: number, C: number, h: number, bgY: number): string {
  if (contrastRatio(hex, SCREEN_CANVAS_BACKGROUND.light) >= SCREEN_INK_MIN_CONTRAST) return hex;
  const ceil = Math.cbrt((bgY + 0.05) / SCREEN_INK_TARGET_CONTRAST - 0.05);
  const bottom = SCREEN_INK_LIGHT_BOTTOM + Math.min(1, C / 0.12) * (SCREEN_INK_LIGHT_BOTTOM_CHROMA - SCREEN_INK_LIGHT_BOTTOM);
  const targetL = ceil - ((Math.max(l, ceil) - ceil) / (1 - ceil)) * (ceil - bottom);
  return oklchAtLuminance(C, h, Math.min(targetL ** 3, ceil ** 3), false);
}

function computeScreenInk(hex: string, theme: 'dark' | 'light'): string {
  const [r, g, b] = hexToRgb(hex);
  const spread = Math.max(r, g, b) - Math.min(r, g, b);
  // Black on the dark canvas and white on the light one are shown as colour 7, by the rule DXF export writes as 7.
  if (theme === 'dark' && isNearBlackRgb(r, g, b, spread)) return ACI_STANDARD_COLORS[7];
  if (theme === 'light' && isNearWhiteRgb(r, g, b, spread)) return '#111827';
  const bgY = relativeLuminance(SCREEN_CANVAS_BACKGROUND[theme]);
  const [l, chroma, h] = hexToOklch(hex);
  const C = chroma < 0.01 ? 0 : chroma; // a grey stays a grey
  const grey = Math.max(0, Math.min(1, (SCREEN_INK_COLOUR_CHROMA - chroma) / (SCREEN_INK_COLOUR_CHROMA - SCREEN_INK_GREY_CHROMA)));
  const ramps = screenInkRampsFor(theme);
  const u = logContrast(relativeLuminance(hex));
  let colourU: number;
  if (theme === 'dark') {
    colourU = u >= ramps.colour[1][0] ? u : rampAt(ramps.colour, u);
  } else {
    const ink = lightColourInk(hex, l, C, h, bgY);
    if (grey === 0) return ink;
    colourU = ink === hex ? u : logContrast(relativeLuminance(ink));
  }
  const target = grey * rampAt(ramps.grey, u) + (1 - grey) * colourU;
  if (Math.abs(target - u) < 1e-9) return hex;
  // A dark saturated colour lifted on the dark canvas is also muted by how dark it was, so its shades stay apart
  // (the room between 3 : 1 and the knee is small). The hue is kept, and so is the chroma of every other colour.
  const knee = ramps.colour.length ? ramps.colour[1][0] : 0;
  const mute = theme === 'dark' && target > u ? SCREEN_INK_MUTE + (1 - SCREEN_INK_MUTE) * Math.min(1, u / knee) : 1;
  const outC = C * (grey + (1 - grey) * mute);
  // The lightness is found for the new luminance: the nearer of the two neighbouring hex colours, never under 3 : 1.
  const y = fromLogContrast(target);
  const [darker, lighter] = oklchAround(outC, h, y);
  const nearer = Math.abs(relativeLuminance(lighter) - y) <= Math.abs(relativeLuminance(darker) - y) ? lighter : darker;
  const bg = SCREEN_CANVAS_BACKGROUND[theme];
  if (contrastRatio(nearer, bg) >= SCREEN_INK_MIN_CONTRAST) return nearer;
  return theme === 'dark' ? lighter : darker;
}

const screenInkCache: Record<'dark' | 'light', Map<string, string>> = { dark: new Map(), light: new Map() };

/**
 * The colour a drawing colour is shown in on the Model Space canvas (sort-paa-moerkt-01, graatoner-laerred-01). Every
 * colour keeps at least 3 : 1 against the background, with the same hue. Black on the dark canvas and white on the
 * light one are shown as colour 7. Greys follow a ramp that keeps their order and a clear step between them; dark
 * saturated colours are lifted in order; colours that are already clearly visible are shown unchanged. Only the screen: the drawing,
 * Properties, files, PDF, SVG, print, the paper sheet and the print preview keep the colour itself.
 * Cached per colour and background, so the drawing loop does one map lookup.
 */
export function screenInkColor(color: string, theme: 'dark' | 'light'): string {
  const cache = screenInkCache[theme];
  const hit = cache.get(color);
  if (hit !== undefined) return hit;
  const out = HEX_COLOR_RE.test(color) ? computeScreenInk(color, theme) : color;
  if (cache.size >= SCREEN_INK_CACHE_MAX) cache.clear();
  cache.set(color, out);
  return out;
}

export function resolveEntityLinetype(
  entity: CadEntity,
  doc: CadDocument,
  parentLinetype?: Exclude<LinetypeName, 'BYLAYER'>,
): Exclude<LinetypeName, 'BYLAYER'> {
  let raw: string = entity.linetype;
  if (raw === 'BYBLOCK') {
    const pLt: string | undefined = parentLinetype;
    raw = pLt && pLt !== 'BYBLOCK' ? pLt : 'CONTINUOUS';
  } else if (raw === 'BYLAYER') {
    const layer = getLayer(doc, entity.layer);
    raw = layer ? layer.linetype : 'CONTINUOUS';
    if (raw === 'BYBLOCK' || raw === 'BYLAYER') raw = 'CONTINUOUS';
  }
  return (Object.prototype.hasOwnProperty.call(LINETYPE_DASHES, raw) ? raw : 'CONTINUOUS') as Exclude<LinetypeName, 'BYLAYER'>;
}

/**
 * The lineweight an object is drawn and plotted with, in mm (never negative). ByBlock is replaced by the copy's
 * lineweight when a block is resolved (`resolveInsertEntities`); outside a block it is drawn with Default, as
 * Default itself is.
 */
export function resolveEntityLineweight(entity: Pick<CadEntity, 'lineweight' | 'layer'>, doc: CadDocument): number {
  const lw = entity.lineweight;
  if (lw >= 0) return lw;
  if (lw === LINEWEIGHT_BYBLOCK || lw === LINEWEIGHT_DEFAULT) return DEFAULT_LINEWEIGHT_MM;
  const layer = getLayer(doc, entity.layer);
  return layer && layer.lineweight >= 0 ? layer.lineweight : DEFAULT_LINEWEIGHT_MM;
}

export const LAYER_HANDLE_PREFIX = 'tbl:LAYER:';
export const STYLE_HANDLE_PREFIX = 'tbl:STYLE:';

/**
 * Deterministic, two-pass bijective table-record handle resolver.
 * Pass 1 reserves every explicit `.handle`.
 * Pass 2 assigns implicit handles strictly in array creation order, registering EVERY derived
 * `#N` handle into `used` so records never collide even when names like `A#2` are created later.
 */
export function resolveAllTableHandles(
  prefix: string,
  allRecords: readonly { name: string; handle?: string }[],
): string[] {
  const handles = new Array<string>(allRecords.length);
  const used = new Set<string>();
  for (let i = 0; i < allRecords.length; i++) {
    const h = allRecords[i].handle;
    if (h && !used.has(h.toLowerCase())) {
      handles[i] = h;
      used.add(h.toLowerCase());
    }
  }
  for (let i = 0; i < allRecords.length; i++) {
    if (handles[i]) continue;
    const base = `${prefix}${allRecords[i].name}`;
    let cand = base;
    if (used.has(cand.toLowerCase())) {
      let suffix = 2;
      while (used.has(`${base}#${suffix}`.toLowerCase())) {
        suffix++;
      }
      cand = `${base}#${suffix}`;
    }
    handles[i] = cand;
    used.add(cand.toLowerCase());
  }
  return handles;
}

export function allocateUniqueTableHandle(
  prefix: string,
  target: { name: string; handle?: string },
  allRecords: readonly { name: string; handle?: string }[],
): string {
  if (target.handle) return target.handle;
  const idx = allRecords.indexOf(target);
  if (idx >= 0) {
    return resolveAllTableHandles(prefix, allRecords)[idx];
  }
  const withNew = [...allRecords, target];
  return resolveAllTableHandles(prefix, withNew)[allRecords.length];
}

/**
 * Freeze any implicit non-default derived handle (`#2`, `#3`, ...) onto its record before
 * deleting/purging another record, so deleting a renamed layer/style can NEVER re-point an
 * issued handle to a different record!
 */
export function freezeNonDefaultTableHandles<T extends { name: string; handle?: string }>(
  prefix: string,
  records: readonly T[],
): T[] {
  const resolved = resolveAllTableHandles(prefix, records);
  let changed = false;
  const out = records.map((rec, i) => {
    const h = resolved[i];
    if (!rec.handle && h.toLowerCase() !== `${prefix}${rec.name}`.toLowerCase()) {
      changed = true;
      return { ...rec, handle: h };
    }
    return rec;
  });
  return changed ? out : (records as T[]);
}

/** White paper background that auto-darkened PDF/print strokes & text are held against. */
export const PLOT_INK_WHITE_BG = '#ffffff';
/** WCAG 2 non-text graphics contrast threshold below which pale strokes & text are darkened (leaves >= 3:1 colors like pure red, blue & magenta byte-exact). */
export const PLOT_INK_TRIGGER_CONTRAST = 3.0;
/** WCAG 2 AA normal-text contrast target that darkened pale strokes & text are brought to. */
export const PLOT_INK_MIN_CONTRAST = 4.5;
const PLOT_INK_TARGET_Y = (1 + 0.05) / PLOT_INK_MIN_CONTRAST - 0.05;
const PLOT_DARKEN_CACHE_MAX = 4096;
const plotDarkenCache = new Map<string, string>();

function isNeutralPaperWhite(hex: string): boolean {
  const [r, g, b] = hexToRgb(hex);
  const spread = Math.max(r, g, b) - Math.min(r, g, b);
  return isNearWhiteRgb(r, g, b, spread);
}

function neutralPaperInk(normHex: string): string {
  return normHex === '#ffffff' ? '#000000' : '#111827';
}

/**
 * Darken any stroke or text color whose WCAG 2 contrast against white paper is below 3.0 : 1
 * (the graphics legibility floor) to >= 4.5 : 1, preserving its OKLCh hue so cyan stays cyan,
 * green stays green, and yellow stays ochre. Colors that already meet >= 3.0 : 1 (including
 * pure laser/cutter red `#ff0000`, blue `#0000ff`, magenta `#ff00ff`, and ACI 1/5/6) are returned
 * byte-exact. Neutral near-white ink (`#e6edf3`, `#f8fafc`, `#ffffff`) maps cleanly to dark ink.
 */
export function darkenLightPlotColor(hex: string): string {
  const hit = plotDarkenCache.get(hex);
  if (hit !== undefined) return hit;
  if (!HEX_COLOR_RE.test(hex)) return hex;
  const norm = normalizeHexColor(hex);
  let out: string;
  if (isNeutralPaperWhite(norm)) {
    out = neutralPaperInk(norm);
  } else if (contrastRatio(norm, PLOT_INK_WHITE_BG) >= PLOT_INK_TRIGGER_CONTRAST) {
    out = norm;
  } else {
    const [, chroma, h] = hexToOklch(norm);
    const C = chroma < 0.01 ? 0 : chroma; // neutral greys stay grey
    out = oklchAtLuminance(C, h, PLOT_INK_TARGET_Y, false);
  }
  if (plotDarkenCache.size >= PLOT_DARKEN_CACHE_MAX) plotDarkenCache.clear();
  plotDarkenCache.set(hex, out);
  return out;
}

/** Count visible layers / explicit entity colors that would print below 3:1 on white paper (excluding near-white ACI 7 and area fills). */
export function countPalePlotColors(doc: CadDocument): number {
  let count = 0;
  const isPaleColor = (hex: string): boolean => {
    if (!HEX_COLOR_RE.test(hex)) return false;
    const norm = normalizeHexColor(hex);
    if (isNeutralPaperWhite(norm)) return false;
    return contrastRatio(norm, PLOT_INK_WHITE_BG) < PLOT_INK_TRIGGER_CONTRAST;
  };
  const layerHasAny = new Set<string>();
  const layerHasNonFill = new Set<string>();
  for (const e of doc.entities) {
    const k = e.layer.toLowerCase();
    layerHasAny.add(k);
    if (!isAreaFillEntity(e)) layerHasNonFill.add(k);
  }
  for (const l of doc.layers) {
    const k = l.name.toLowerCase();
    if (layerHasAny.has(k) && !layerHasNonFill.has(k)) continue;
    if (l.visible && !l.frozen && l.printable !== false && isPaleColor(l.color)) count++;
  }
  for (const e of doc.entities) {
    if (isAreaFillEntity(e)) continue;
    if (e.color && e.color !== 'BYLAYER' && e.color !== 'BYBLOCK' && isPaleColor(e.color)) count++;
  }
  return count;
}

/**
 * "Darken light colours" for one sheet: on unless the sheet says no, never in black and white. One rule for the PDF
 * dialog's preview, Plot, Publish PDF and Export All as PDF, so a sheet without the choice (one never opened in the PDF
 * dialog, an imported sheet) prints the way the dialog shows it (pdf-alle-ark-01).
 */
export function sheetDarkensLightColors(sheet: { monochrome?: boolean; autoDarkenLightColors?: boolean }): boolean {
  return !sheet.monochrome && sheet.autoDarkenLightColors !== false;
}

/** Shared sheet plot-style context used by vector PDF export, Paper Space on screen, and Plot Preview. */
export interface SheetPlotColorContext {
  pdfA?: boolean;
  ctb?: readonly PlotStyleEntry[];
  stb?: readonly NamedPlotStyleEntry[];
  useStb: boolean;
  monochrome: boolean;
  grayscale: boolean;
  autoDarken: boolean;
}

export function buildSheetPlotColorContext(
  doc: CadDocument,
  layout: Pick<LayoutConfig, 'monochrome' | 'autoDarkenLightColors' | 'plotStyleName' | 'pdfA'>,
): SheetPlotColorContext {
  const styleName = (layout.plotStyleName ?? '').toLowerCase();
  const monochrome = Boolean(layout.monochrome || styleName.startsWith('monochrome'));
  // Named plot styles switch the colour table off: an object without a named style prints with its own colour and
  // lineweight, never through the CTB pens (plotstil-stb-graatone-01).
  const stbMode = doc.plotStyleMode === 'stb';
  return {
    pdfA: Boolean(layout.pdfA),
    ctb: styleName.startsWith('none') || stbMode ? undefined : doc.ctbTable,
    stb: styleName.startsWith('none') ? undefined : doc.stbTable,
    useStb: doc.plotStyleMode === 'stb' && Boolean(doc.stbTable?.length),
    monochrome,
    grayscale: styleName.startsWith('grayscale'),
    autoDarken: sheetDarkensLightColors({ monochrome, autoDarkenLightColors: layout.autoDarkenLightColors }),
  };
}

function applyScreening(hex: string, screening: number): string {
  const screen = Math.min(100, Math.max(0, screening)) / 100;
  if (screen >= 1) return hex;
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex(255 - (255 - r) * screen, 255 - (255 - g) * screen, 255 - (255 - b) * screen);
}

/**
 * Single source of truth for paper/PDF entity color & lineweight across Plot, Publish, Export All,
 * Tiled Plot, Paper Space on screen, and Plot Preview (including blocks and Xrefs).
 *
 * - User CTB and STB rules always win.
 * - Area fills (`SOLID` hatches & `gradient`s) keep their lightness in color and become luminance gray in monochrome.
 * - Adaptive Color 7 (`#e6edf3` / ACI 7) on a fill means "black on paper" and stays dark.
 * - Strokes, text, and line hatch patterns (`ANSI31`, etc.) darken as before.
 */
export function resolvePlotEntityColorAndWeight(
  entity: CadEntity,
  doc: CadDocument,
  ctx: SheetPlotColorContext,
  rawObjectColor: string,
  rawLineweight: number,
  parentColor?: string,
  parentIsColor7?: boolean,
): { color: string; lineweight: number } {
  const isFill = isAreaFillEntity(entity);
  const isColor7 = isAdaptiveColor7(entity, doc, parentColor, parentIsColor7);
  const normRaw = normalizeHexColor(rawObjectColor);
  const layerObj = getLayer(doc, entity.layer);
  const stbStyleName = entity.plotStyleName ?? layerObj?.plotStyleName;
  const matchedStb =
    ctx.useStb && stbStyleName
      ? ctx.stb?.find((s) => s.name.toLowerCase() === stbStyleName.toLowerCase())
      : undefined;

  if (ctx.useStb && stbStyleName) {
    const lineweight = matchedStb && matchedStb.lineweightMm >= 0 ? matchedStb.lineweightMm : rawLineweight;
    const hasExplicitOut = Boolean(matchedStb && matchedStb.outputColor.toUpperCase() !== 'OBJECT');
    let out: string;
    if (hasExplicitOut) {
      out = normalizeHexColor(matchedStb!.outputColor);
      if (ctx.monochrome) out = isFill ? toGrayscaleHex(out) : '#000000';
    } else if (isFill) {
      if (isColor7) {
        out = ctx.monochrome ? '#000000' : '#111827';
      } else {
        out = ctx.monochrome ? toGrayscaleHex(normRaw) : normRaw;
      }
    } else if (ctx.monochrome) {
      out = '#000000';
    } else if (entity.colorTrueColor && entity.colorAci === 255) {
      out = '#fefefe';
    } else if (ctx.autoDarken) {
      out = darkenLightPlotColor(normRaw);
    } else {
      out = isColor7 || isNeutralPaperWhite(normRaw) ? neutralPaperInk(normRaw) : normRaw;
    }
    if ((matchedStb?.grayscale || ctx.grayscale) && !ctx.monochrome) {
      out = toGrayscaleHex(out);
    }
    if (matchedStb) out = applyScreening(out, matchedStb.screening);
    return { color: out, lineweight };
  }

  const matchedCtb = ctx.ctb?.find((e) => normalizeHexColor(e.sourceColor) === normRaw);
  const lineweight = matchedCtb && matchedCtb.lineweightMm >= 0 ? matchedCtb.lineweightMm : rawLineweight;
  const hasExplicitCtbOut = Boolean(matchedCtb && matchedCtb.outputColor.toUpperCase() !== 'OBJECT');
  // A pen marked grayscale prints gray like a Grayscale sheet, also when it keeps the object's colour.
  const grayscale = ctx.grayscale || Boolean(matchedCtb?.grayscale);

  if (isFill) {
    let out: string;
    if (hasExplicitCtbOut) {
      out = normalizeHexColor(matchedCtb!.outputColor);
      if (ctx.monochrome) out = toGrayscaleHex(out);
    } else if (isColor7) {
      out = ctx.monochrome ? '#000000' : '#111827';
    } else {
      out = ctx.monochrome ? toGrayscaleHex(normRaw) : normRaw;
    }
    if (matchedCtb) out = applyScreening(out, matchedCtb.screening);
    if (grayscale && !ctx.monochrome) out = toGrayscaleHex(out);
    return { color: out, lineweight };
  }

  // Non-fill entities (strokes, text, pattern hatches, dimensions, arrows, leaders, tables, block text & attributes):
  // - CTB / STB explicit output color & monochrome always take precedence.
  // - Auto-darken enforces >= 4.5:1 contrast against white paper while preserving hue.
  // - When auto-darken is OFF, colors stay exact as on screen (except adaptive Color 7 / near-white -> #111827).
  const isExplicitTrueColor = Boolean(entity.colorTrueColor);
  if (isExplicitTrueColor && !ctx.monochrome && !hasExplicitCtbOut) {
    let out: string;
    if (entity.colorAci === 255) {
      out = '#fefefe';
    } else if (ctx.autoDarken && !matchedCtb) {
      out = darkenLightPlotColor(normRaw);
    } else {
      out = isColor7 || isNeutralPaperWhite(normRaw) ? neutralPaperInk(normRaw) : normRaw;
    }
    if (matchedCtb) out = applyScreening(out, matchedCtb.screening);
    if (grayscale) out = toGrayscaleHex(out);
    return { color: out, lineweight };
  }

  let out: string;
  if (ctx.monochrome) {
    out = '#000000';
  } else if (hasExplicitCtbOut) {
    out = normalizeHexColor(matchedCtb!.outputColor);
  } else if (ctx.autoDarken && !matchedCtb) {
    out = darkenLightPlotColor(normRaw);
  } else {
    out = isColor7 || isNeutralPaperWhite(normRaw) ? neutralPaperInk(normRaw) : normRaw;
  }
  if (matchedCtb) out = applyScreening(out, matchedCtb.screening);
  if (grayscale && !ctx.monochrome) out = toGrayscaleHex(out);
  return { color: out, lineweight };
}

/** The colour of a run inside MTEXT (`{\C1;…}`, `{\c…;…}`, `\C256;`, `\C0;`), as `parseRichMText` gives it. */
export interface InlineTextColor {
  color?: string;
  colorAci?: number;
  colorTrueColor?: boolean;
  colorBy?: 'layer' | 'block';
}

/** The colour of the block copy an MTEXT with `\C0;` runs was resolved from (`resolveInsertEntities`). */
const inlineBlockColors = new WeakMap<CadEntity, InlineBlockColor>();

/** A block copy's colour; `layer` only when the copy is ByLayer (the copy's layer, not the text's). */
export type InlineBlockColor = Pick<CadEntity, 'color' | 'colorAci' | 'colorTrueColor'> & { layer?: string };

/** Records the colour of the block copy `text` (an MTEXT placed from a block) is in, for its `\C0;` runs. */
export function setInlineBlockColor(text: CadEntity, copy: InlineBlockColor): void {
  inlineBlockColors.set(text, copy);
}

/**
 * mtext-lagfarve-01: the object a `\C256;` (ByLayer) or `\C0;` (ByBlock) run of `entity` is drawn as. It is the
 * text itself with its colour ByLayer, or with the colour of the block copy it is in. Where that copy is not known,
 * the run is ByBlock and takes the parent colour the caller draws with, as any ByBlock object does.
 */
export function inlineRunObject(entity: CadEntity, colorBy: 'layer' | 'block'): CadEntity {
  const copy = colorBy === 'block' ? inlineBlockColors.get(entity) : undefined;
  if (copy) {
    return { ...entity, color: copy.color, colorAci: copy.colorAci, colorTrueColor: copy.colorTrueColor, layer: copy.layer ?? entity.layer } as CadEntity;
  }
  return { ...entity, color: colorBy === 'layer' ? 'BYLAYER' : 'BYBLOCK', colorAci: undefined, colorTrueColor: undefined } as CadEntity;
}

/**
 * Apply the same plot rules and paper contrast to MTEXT runs as to individual objects.
 * ByLayer and ByBlock runs inherit their colour from the layer or block being drawn.
 */
export function resolvePlotInlineTextColor(
  entity: CadEntity,
  doc: CadDocument,
  ctx: SheetPlotColorContext,
  run: InlineTextColor,
  parentColor?: string,
  parentIsColor7?: boolean,
): string {
  if (run.colorBy) {
    const obj = inlineRunObject(entity, run.colorBy);
    return resolvePlotEntityColorAndWeight(obj, doc, ctx, resolveEntityColor(obj, doc, 'dark', parentColor), 0, parentColor, parentIsColor7).color;
  }
  const raw = normalizeHexColor(run.color ?? '');
  const asObject = { ...entity, color: raw, colorAci: run.colorAci, colorTrueColor: run.colorTrueColor } as CadEntity;
  const ink = resolvePlotEntityColorAndWeight(asObject, doc, ctx, raw, 0).color;
  // Inline ACI 7 uses black on white paper. Never replace ink selected by a pen or named style.
  if (run.colorAci === 7 && ink === '#111827' &&
      !(ctx.useStb && (entity.plotStyleName ?? getLayer(doc, entity.layer)?.plotStyleName)) &&
      !ctx.ctb?.some((pen) => normalizeHexColor(pen.sourceColor) === raw)) return '#000000';
  return ink;
}

/**
 * Resolve one color stop (or PDF midpoint color) of a `gradient` entity under sheet plot rules:
 * user STB/CTB overrides win; otherwise keeps its lightness in color and converts to luminance gray in monochrome/grayscale.
 */
export function resolvePlotGradientColor(
  entity: CadEntity,
  doc: CadDocument,
  ctx: SheetPlotColorContext,
  stopHex: string,
): string {
  const norm = normalizeHexColor(stopHex);
  const layerObj = getLayer(doc, entity.layer);
  const stbStyleName = entity.plotStyleName ?? layerObj?.plotStyleName;
  const matchedStb =
    ctx.useStb && stbStyleName
      ? ctx.stb?.find((s) => s.name.toLowerCase() === stbStyleName.toLowerCase())
      : undefined;
  if (ctx.useStb && stbStyleName) {
    let out =
      matchedStb && matchedStb.outputColor.toUpperCase() !== 'OBJECT'
        ? normalizeHexColor(matchedStb.outputColor)
        : norm;
    if (ctx.monochrome || matchedStb?.grayscale || ctx.grayscale) out = toGrayscaleHex(out);
    if (matchedStb) out = applyScreening(out, matchedStb.screening);
    return out;
  }
  const matchedCtb = ctx.ctb?.find((e) => normalizeHexColor(e.sourceColor) === norm);
  let out =
    matchedCtb && matchedCtb.outputColor.toUpperCase() !== 'OBJECT'
      ? normalizeHexColor(matchedCtb.outputColor)
      : norm;
  if (ctx.monochrome || ctx.grayscale || matchedCtb?.grayscale) out = toGrayscaleHex(out);
  if (matchedCtb) out = applyScreening(out, matchedCtb.screening);
  return out;
}

/** The document a sheet prints: with light colours darkened when the sheet asks for it. */
export function plotDocForSheet(doc: CadDocument, sheet: { monochrome?: boolean; autoDarkenLightColors?: boolean }): CadDocument {
  return sheetDarkensLightColors(sheet) ? applyAutoDarkenDocForPlot(doc) : doc;
}

/**
 * Shallow, non-mutating color-darkened document view.
 * Preserves raw colors on non-Color-7 area fills (`SOLID` hatches & `gradient`s) while darkening pale lines/text.
 */
export function applyAutoDarkenDocForPlot(doc: CadDocument): CadDocument {
  const ctbSources = new Set((doc.plotStyleMode === 'stb' ? [] : doc.ctbTable ?? []).map((e) => e.sourceColor.trim().toLowerCase()));
  const origLayerColors = new Map<string, string>();
  for (const l of doc.layers) origLayerColors.set(l.name.toLowerCase(), l.color);
  let layersChanged = false;
  const layers = doc.layers.map((l) => {
    if (ctbSources.has(l.color.trim().toLowerCase())) return l;
    const next = darkenLightPlotColor(l.color);
    if (next === l.color) return l;
    layersChanged = true;
    return { ...l, color: next };
  });
  const mapList = (list: readonly CadEntity[]): { list: CadEntity[]; changed: boolean } => {
    let changed = false;
    const out = list.map((e) => {
      if (isAreaFillEntity(e)) {
        if (e.color === 'BYLAYER' && !isAdaptiveColor7(e, doc)) {
          const rawLayerCol = origLayerColors.get(e.layer.toLowerCase());
          if (rawLayerCol && darkenLightPlotColor(rawLayerCol) !== rawLayerCol && !ctbSources.has(rawLayerCol.trim().toLowerCase())) {
            changed = true;
            return { ...e, color: rawLayerCol };
          }
        }
        return e;
      }
      if (!e.color || e.color === 'BYLAYER' || e.color === 'BYBLOCK') return e;
      if (ctbSources.has(e.color.trim().toLowerCase())) return e;
      const next = darkenLightPlotColor(e.color);
      if (next === e.color) return e;
      changed = true;
      return { ...e, color: next };
    });
    return { list: changed ? out : (list as CadEntity[]), changed };
  };
  const ents = mapList(doc.entities);
  let blocksChanged = false;
  let blocks = doc.blocks;
  for (const [key, blk] of Object.entries(doc.blocks)) {
    const mapped = mapList(blk.entities);
    if (mapped.changed) {
      if (!blocksChanged) {
        blocks = { ...doc.blocks };
        blocksChanged = true;
      }
      blocks[key] = { ...blk, entities: mapped.list };
    }
  }
  let layoutsChanged = false;
  const layouts = doc.layouts.map((l) => {
    if (!l.paperEntities?.length) return l;
    const mapped = mapList(l.paperEntities);
    if (!mapped.changed) return l;
    layoutsChanged = true;
    return { ...l, paperEntities: mapped.list };
  });
  if (!layersChanged && !ents.changed && !blocksChanged && !layoutsChanged) return doc;
  return {
    ...doc,
    layers: layersChanged ? layers : doc.layers,
    entities: ents.changed ? ents.list : doc.entities,
    blocks: blocksChanged ? blocks : doc.blocks,
    layouts: layoutsChanged ? layouts : doc.layouts,
  };
}
