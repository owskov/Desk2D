// Multi-material detection, part-text quantity parsing, live doubtful-layer scaling,
// and Windows/Unicode-safe export filenames for 2D Nesting Studio (nesting-materialer-01).

import { hasHoleWord, tokenizeCadName } from '@core/cutLayerNames';
import { isMarkLayerName } from '../laser/layerRoles';
import { nestLayerName } from './nestLeftOut';
import type { ExtractedNestPart, NestDoubtfulLayer } from './nestingEngine';

/** Material words across all 13 UI languages and common workshop/metal/wood/plastic shorthand. */
const MATERIAL_WORDS = new Set<string>([
  // Steel / Stainless / Iron
  'steel', 'mildsteel', 'carbon', 'karbon', 'stål', 'staal', 'stahl', 'acero', 'acier', 'acciaio',
  'stal', 'aço', 'aco', 'celik', 'çelik', 'rustfri', 'rustfrit', 'rustfritt', 'rostfrei', 'rostfritt',
  'stainless', 'inox', 'edelstahl', 'nierdzewna', 'paslanmaz', 'aisi', 's235', 's355', 'dd11', 'dc01',
  'galv', 'galvanized', 'galvaniseret', 'verzinkt', 'corten', 'jern', 'iron', 'eisen', 'fer', 'hierro',
  'ferro', 'sortjern', 'svartplåt', 'svartplat', 'v2a', 'v4a',
  // Aluminum / Alloys
  'alu', 'alum', 'aluminium', 'aluminum', 'aluminio', 'alluminio', 'aluminyum', 'almg', 'almg3', 'aw5754',
  // Non-ferrous metals
  'copper', 'kobber', 'kupfer', 'cobre', 'cuivre', 'rame', 'koper', 'miedz', 'miedź', 'bakir', 'bakır',
  'brass', 'messing', 'laton', 'latón', 'laiton', 'ottone', 'mosiadz', 'mosiądz', 'pirinc', 'pirinç',
  'bronze', 'brons', 'bronce', 'titanium', 'titan', 'titanio', 'titane', 'zinc', 'zink', 'sink',
  // Wood & Panels
  'wood', 'træ', 'trae', 'holz', 'madera', 'bois', 'legno', 'hout', 'drewno', 'madeira', 'träd',
  'ahsap', 'ahşap', 'ply', 'plywood', 'krydsfiner', 'kryssfiner', 'sperrholz', 'contrachapado',
  'contreplaque', 'contreplaqué', 'multiplex', 'sklejka', 'mdf', 'hdf', 'osb', 'birch', 'birk',
  'birke', 'oak', 'eg', 'eiche', 'pine', 'fyr', 'kiefer', 'walnut', 'valnød', 'valnod', 'beech',
  'bøg', 'bog', 'buche', 'balsa', 'bamboo', 'bambus', 'veneer', 'finer', 'melamine', 'laminate',
  'dibond', 'alucobond', 'carbonfiber', 'cfk', 'gfk', 'fr4',
  // Plastics, Acrylic, Foam, Rubber, Leather, Cardboard
  'acrylic', 'akryl', 'acryl', 'acrilico', 'acrílico', 'acrylique', 'plexiglas', 'plexi', 'pmma',
  'polycarbonate', 'polykarbonat', 'lexan', 'pvc', 'abs', 'pom', 'delrin', 'acetal', 'hdpe', 'ldpe',
  'pehd', 'petg', 'ptfe', 'teflon', 'nylon', 'pa6', 'plastic', 'plastik', 'plast', 'kunststoff',
  'plastico', 'plástico', 'plastique', 'foam', 'skum', 'schaum', 'rubber', 'gummi', 'caucho',
  'caoutchouc', 'silicone', 'silikone', 'leather', 'læder', 'laeder', 'leder', 'cuero', 'cuir',
  'felt', 'filt', 'filz', 'fieltro', 'feutre', 'cardboard', 'pap', 'pappe', 'carton', 'cartón',
  'corrugated', 'kraft', 'paper', 'papir', 'papier', 'cork', 'kork', 'glass', 'glas', 'vidrio', 'verre',
]);

/** Chinese material stems (CJK does not separate tokens by spaces). */
const CJK_MATERIAL_RE = /不锈钢|胶合板|密度板|亚克力|黄铜|纸板|钢|铝|铜|钛|木|塑料|橡胶|皮革/;

/** Explicit thickness token in a layer name (3mm, 2.5mm, 2,5 mm, 1/4in, 0.25in, 16ga, thk3, 1.5cm). */
const LAYER_THICKNESS_RE =
  /(?:^|[\s_\-.(\[])(?:\d+\/\d+\s*(?:in|"|inch)|(?:\d+(?:[.,]\d+)?)\s*(?:mm|cm|in|inch|ga|gauge)|thk[\s_=-]*\d+(?:[.,]\d+)?|t[=_-]\d+(?:[.,]\d+)?)(?:$|[\s_\-.)\]])/i;

/** Non-cutting CAD annotation layer names that never represent a cutting material. */
const NON_MATERIAL_LAYER_RE =
  /^(?:0|defpoints|dimensions?|dims?|center|centerlines?|hatch|text|tekst|annot(?:ation)?|notes?|titleblock|viewports?|construction|grid)$/i;

/**
 * True when a layer name looks like a material or sheet thickness (e.g. `STEEL_3MM`, `ALU_5MM`,
 * `ACERO_2MM`, `INOX_4MM`, `Stål 3 mm`, `3MM`, `PLYWOOD_12MM`, `钢板_3mm`).
 * Generic cutting layers (`0`, `CUT`, `SKAR`), hole layers (`HOLES`, `HAL`), and marking/bend/engrave
 * layers (`BEND`, `GRAVERING`, `GRABADO`) return false.
 */
export function looksLikeMaterialOrThicknessLayer(rawLayer: string): boolean {
  const clean = nestLayerName(rawLayer).trim();
  if (!clean || NON_MATERIAL_LAYER_RE.test(clean)) return false;
  if (isMarkLayerName(clean)) return false;
  const hasThickness = LAYER_THICKNESS_RE.test(clean);
  if (hasThickness) return true;
  if (CJK_MATERIAL_RE.test(clean)) return true;
  // Tokenize with full Unicode letter support (handles æøå, äöüß, áéíóúñ, çğış, ąćęłńóśźż, etc.)
  const unicodeTokens = clean
    .replace(/([\p{Ll}])([\p{Lu}])/gu, '$1 $2')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/u)
    .filter(Boolean);
  const cadTokens = tokenizeCadName(clean);
  const allTokens = new Set([...unicodeTokens, ...cadTokens]);
  for (const tok of allTokens) {
    if (MATERIAL_WORDS.has(tok)) return true;
  }
  return false;
}

/** True when a layer is strictly an auxiliary hole or marking layer (never a separate sheet material). */
export function isAuxiliaryNonMaterialLayer(rawLayer: string): boolean {
  const clean = nestLayerName(rawLayer).trim();
  if (!clean) return false;
  if (isMarkLayerName(clean)) return true;
  if (hasHoleWord(clean) && !looksLikeMaterialOrThicknessLayer(clean)) return true;
  return false;
}

export interface NestMaterialGroup {
  /** Case-insensitive stable grouping key (e.g. `'steel_3mm'`). */
  key: string;
  /** First-seen clean layer name (e.g. `'STEEL_3MM'`). */
  name: string;
  /** Part IDs belonging to this material group. */
  partIds: string[];
  /** Whether this layer matched material/thickness heuristics. */
  isMaterialLike: boolean;
}

export interface NestMaterialDetection {
  /** True when parts span 2+ distinct layers and at least one looks like a material or thickness. */
  hasMultipleMaterials: boolean;
  /** Material groups in first-seen drawing order (empty when single material). */
  groups: NestMaterialGroup[];
  /** Map from partId -> clean material/layer display name (only populated when `hasMultipleMaterials`). */
  materialByPartId: Map<string, string>;
}

/**
 * Inspect extracted outer parts and determine whether they lie on multiple material/thickness layers.
 * Hole, bend, and engraving layers inside parts are already attached to their parent part and excluded;
 * detached auxiliary hole/marking layers never trigger a false multi-material prompt either.
 */
export function detectNestMaterialGroups(
  parts: readonly (Pick<ExtractedNestPart, 'id' | 'layer'> & { outerEntities?: ExtractedNestPart['outerEntities'] })[],
  units = '',
): NestMaterialDetection {
  const empty: NestMaterialDetection = { hasMultipleMaterials: false, groups: [], materialByPartId: new Map() };
  if (parts.length < 2) return empty;

  // A part that carries its own stock (cut-list material and thickness, e.g. a Box Maker plate) is grouped by that stock
  // when the parts name two or more different stocks (a 6 mm birch box and a 3 mm MDF box). With one stock only, every
  // part is grouped by its layer as before, so older drawings ask nothing new.
  const stockOf = (p: (typeof parts)[number]): string => {
    const meta = p.outerEntities?.find((e) => e.cutListMeta)?.cutListMeta;
    const t = meta?.thickness;
    const thickness = typeof t === 'number' && Number.isFinite(t) && t > 0 ? `${Number(t.toPrecision(6))}${units ? ` ${units}` : ''}` : '';
    return [meta?.material?.trim() ?? '', thickness].filter(Boolean).join(' ');
  };
  const stocks = new Map(parts.map((p) => [p.id, stockOf(p)]));
  const byStock = new Set([...stocks.values()].filter(Boolean)).size >= 2;

  const byKey = new Map<string, NestMaterialGroup>();
  for (const p of parts) {
    const stock = byStock ? stocks.get(p.id) ?? '' : '';
    const clean = stock || nestLayerName(p.layer).trim() || '0';
    // The key is the lower-case name: the material chips in NEST filter the part list by it.
    const key = clean.toLowerCase();
    let grp = byKey.get(key);
    if (!grp) {
      grp = {
        key,
        name: clean,
        partIds: [],
        isMaterialLike: stock ? true : looksLikeMaterialOrThicknessLayer(clean),
      };
      byKey.set(key, grp);
    }
    grp.partIds.push(p.id);
  }

  const allGroups = [...byKey.values()];
  const candidateGroups = allGroups.filter((g) => !isAuxiliaryNonMaterialLayer(g.name));
  const materialLikeCount = candidateGroups.filter((g) => g.isMaterialLike).length;

  if (candidateGroups.length < 2 || materialLikeCount < 1) {
    return empty;
  }

  // If any auxiliary parts exist alongside real material groups, keep them grouped on their own layer
  // so no part is ever dropped or double-counted.
  const finalGroups = allGroups;
  const materialByPartId = new Map<string, string>();
  for (const g of finalGroups) {
    for (const pid of g.partIds) materialByPartId.set(pid, g.name);
  }
  return {
    hasMultipleMaterials: true,
    groups: finalGroups,
    materialByPartId,
  };
}

// ============================================================================
// Part Text Name & Quantity Parsing ("ST-01 x2", "2 x ST-01", "ST-03 ×3", "2 stk.")
// ============================================================================

const QTY_UNIT_RE =
  '(?:stk\\.?|st\\.?|stuks?|stück|stueck|pcs?\\.?|pce\\.?|pi[èe]ces?|uds?\\.?|pzas?\\.?|piezas?|pz\\.?|pezzi|pezzo|szt\\.?|un\\.?|p[çc]s?|pe[çc]as?|adet|ad\\.?|ea\\.?|off|件|个|個|块|片)';
// An explicit unit can be its own field between the part name and a workshop instruction.
// Require a field boundary, so neither the tail of a decimal nor a position number supplies a count.
const NOTE_QTY_RE = new RegExp(String.raw`(?:^|[\s,;，])(\d{1,3})\s*${QTY_UNIT_RE}(?=$|[\s,;，])`, 'giu');
const QTY_PREFIX_WORD_RE = '(?:qty|antal|ant\\.?|cant\\.?|qt[ée]|qta|qtd)';

const PURE_DIM_PAIR_RE = /^\d+(?:[.,]\d+)?\s*[×x]\s*\d+(?:[.,]\d+)?(?:\s*[×x]\s*\d+(?:[.,]\d+)?)?(?:\s*(?:mm|cm|m|in|ft))?$/i;
const PURE_BEND_OR_DIA_RE =
  /^(?:(?:buk|bend|fold|up|down|op|ned)\s*)?\d+(?:[.,]\d+)?\s*(?:°|deg|mm|cm|m|in|ft)?$|^[røØ∅d]\s*\d+(?:[.,]\d+)?(?:\s*(?:mm|cm|m|in|ft))?(?:\s*[/×x]\s*[røØ∅d]?\s*\d+(?:[.,]\d+)?(?:\s*(?:mm|cm|m|in|ft))?)?$/i;
/** Feature/hole callouts like "4x Ø10", "2x M6", "2x R5", "4x 10 mm" are NOT part quantities. */
const FEATURE_CALLOUT_REST_RE =
  /^(?:[øØ∅]\s*\d|[rmdc]\s*\d+(?:[.,]\d+)?(?:$|[\s/×x-])|\d+(?:[.,]\d+)?\s*(?:mm|cm|m|in|ft|°|deg|[×x]))/i;
/** Embedded dimension token such as "40x20" or "120 × 80 mm" inside a longer label (never matches "ST-01 x2"). */
const EMBEDDED_DIM_RE =
  /(?<![\p{L}\p{N}_-])\d+(?:[.,]\d+)?(?:[×x]\d+(?:[.,]\d+)?(?:[×x]\d+(?:[.,]\d+)?)?|\s+[×x]\s+\d+(?:[.,]\d+)?(?:\s+[×x]\s+\d+(?:[.,]\d+)?)?)(?:\s*(?:mm|cm|m|in|ft))?(?![\p{L}\p{N}_-])/giu;

const MAX_SUGGESTED_QTY = 999;

function validSuggestedQty(raw: string): number | undefined {
  if (!/^\d{1,3}$/.test(raw)) return undefined;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= MAX_SUGGESTED_QTY ? n : undefined;
}

function tidyExtractedName(raw: string): string | undefined {
  let s = raw
    .replace(/^[\s,;:\-·(]+/, '')
    .replace(/[\s,;:\-·]+$/, '')
    .trim();
  // Strip unbalanced trailing/leading parens left behind after removing "(x2)"
  if (s.endsWith('(')) s = s.slice(0, -1).trim();
  if (s.startsWith(')')) s = s.slice(1).trim();
  if (s.startsWith('(') && s.endsWith(')')) s = s.slice(1, -1).trim();
  if (!s) return undefined;
  if (PURE_DIM_PAIR_RE.test(s) || PURE_BEND_OR_DIA_RE.test(s)) return undefined;
  return s;
}

/**
 * Parse a cleaned drawing text into an optional part name and an optional suggested quantity.
 * Recognizes patterns such as `"ST-01 x2"`, `"2 x ST-01"`, `"ST-03 ×3"`, `"2 stk."`, `"AL-02 (4 pcs)"`,
 * and `"IN-05 3 uds."`, while strictly rejecting dimensions (`"40x20"`, `"Bracket 40x20"`) and
 * hole/feature callouts (`"4x Ø10"`, `"2x M6"`, `"2x R5"`).
 */
export function parsePartTextNameAndQty(rawText: string): { name?: string; qty?: number } {
  const s = rawText.replace(/\s+/g, ' ').trim();
  if (!s) return {};
  if (PURE_DIM_PAIR_RE.test(s) || PURE_BEND_OR_DIA_RE.test(s)) return {};

  const units = [...s.matchAll(NOTE_QTY_RE)];
  if (units.length > 1) return { name: s };
  const field = units[0];
  if (field && field.index) {
    const before = s.slice(0, field.index);
    if (field[0].startsWith(',') && /\d$/.test(before)) return { name: s }; // decimal comma
    const tail = s.slice(field.index + field[0].length);
    if (/^\s*[,;，]/.test(tail)) {
      const qty = validSuggestedQty(field[1]);
      if (qty) return { name: tidyExtractedName(before.replace(/，$/, '')), qty };
    }
  }

  // 1. Pure quantity-only text (e.g. "2 stk.", "x3", "×2", "3x", "Qty: 4", "2件")
  const pureMultLead = /^[×x]\s*(\d{1,3})$/i.exec(s);
  if (pureMultLead) {
    const qty = validSuggestedQty(pureMultLead[1]);
    return qty ? { qty } : {};
  }
  const pureMultTrail = /^(\d{1,3})\s*[×x]$/i.exec(s);
  if (pureMultTrail) {
    const qty = validSuggestedQty(pureMultTrail[1]);
    return qty ? { qty } : {};
  }
  const pureUnit = new RegExp(`^(\\d{1,3})\\s*${QTY_UNIT_RE}$`, 'iu').exec(s);
  if (pureUnit) {
    const qty = validSuggestedQty(pureUnit[1]);
    return qty ? { qty } : {};
  }
  const purePrefix = new RegExp(`^${QTY_PREFIX_WORD_RE}\\s*[:=]?\\s*(\\d{1,3})$`, 'iu').exec(s);
  if (purePrefix) {
    const qty = validSuggestedQty(purePrefix[1]);
    return qty ? { qty } : {};
  }

  // Mask embedded dimensions like "40x20" or "100 x 50 mm" so they can never be misread as quantities
  const savedDims: string[] = [];
  const masked = s.replace(EMBEDDED_DIM_RE, (m) => {
    const idx = savedDims.length;
    savedDims.push(m);
    return `__DIM${idx}__`;
  });
  const unmask = (txt: string) => txt.replace(/__DIM(\d+)__/g, (_m, i) => savedDims[Number(i)] ?? '');

  // 2. Leading quantity before part name ("2 x ST-01", "2x ST-01", "3 × Bracket", "2 stk. ST-01", "Qty 3 ST-01")
  const leadMult = /^(\d{1,3})\s*[×x]\s+(.+)$/i.exec(masked);
  if (leadMult) {
    const rest = unmask(leadMult[2]).trim();
    if (FEATURE_CALLOUT_REST_RE.test(rest)) return {};
    const qty = validSuggestedQty(leadMult[1]);
    const name = tidyExtractedName(rest);
    if (qty && name) return { name, qty };
  }
  const leadUnit = new RegExp(`^(\\d{1,3})\\s*${QTY_UNIT_RE}[\\s,;:·\\-]+(.+)$`, 'iu').exec(masked);
  if (leadUnit) {
    const rest = unmask(leadUnit[2]).trim();
    if (FEATURE_CALLOUT_REST_RE.test(rest)) return {};
    const qty = validSuggestedQty(leadUnit[1]);
    const name = tidyExtractedName(rest);
    if (qty && name) return { name, qty };
  }
  const leadPrefix = new RegExp(`^${QTY_PREFIX_WORD_RE}\\s*[:=]?\\s*(\\d{1,3})[\\s,;:·\\-]+(.+)$`, 'iu').exec(masked);
  if (leadPrefix) {
    const rest = unmask(leadPrefix[2]).trim();
    if (FEATURE_CALLOUT_REST_RE.test(rest)) return {};
    const qty = validSuggestedQty(leadPrefix[1]);
    const name = tidyExtractedName(rest);
    if (qty && name) return { name, qty };
  }

  // 3. Trailing quantity after part name ("ST-01 x2", "ST-03 ×3", "ST-01 (x2)", "ST-01 2x", "AL-02 (4 pcs)", "IN-05 3 uds.")
  const trailMultLead = /^(.+?)(?:[\s,;:\-·]+|\s*\(\s*)[×x]\s*(\d{1,3})\s*\)?$/i.exec(masked);
  if (trailMultLead) {
    const qty = validSuggestedQty(trailMultLead[2]);
    const name = tidyExtractedName(unmask(trailMultLead[1]));
    if (qty && name) return { name, qty };
  }
  const trailMultNum = /^(.+?)(?:[\s,;:\-·]+|\s*\(\s*)(\d{1,3})\s*[×x]\s*\)?$/i.exec(masked);
  if (trailMultNum) {
    const qty = validSuggestedQty(trailMultNum[2]);
    const name = tidyExtractedName(unmask(trailMultNum[1]));
    if (qty && name) return { name, qty };
  }
  const trailUnit = new RegExp(`^(.+?)(?:[\\s,;:·\\-]+|\\s*\\(\\s*)(\\d{1,3})\\s*${QTY_UNIT_RE}\\s*\\)?$`, 'iu').exec(masked);
  if (trailUnit) {
    const qty = validSuggestedQty(trailUnit[2]);
    const name = tidyExtractedName(unmask(trailUnit[1]));
    if (qty && name) return { name, qty };
  }
  const trailPrefix = new RegExp(`^(.+?)(?:[\\s,;:·\\-]+|\\s*\\(\\s*)${QTY_PREFIX_WORD_RE}\\s*[:=]?\\s*(\\d{1,3})\\s*\\)?$`, 'iu').exec(masked);
  if (trailPrefix) {
    const qty = validSuggestedQty(trailPrefix[2]);
    const name = tidyExtractedName(unmask(trailPrefix[1]));
    if (qty && name) return { name, qty };
  }

  return { name: s };
}

// ============================================================================
// Live Quantity-Scaled Doubtful Layer Counters (Item 4)
// ============================================================================

/**
 * Scale each doubtful layer's closed/open/texts counters by the active requested (or placed)
 * quantity of each part that owns those objects. Falls back to the static extraction count
 * when per-part breakdown (`byPart`) is absent.
 */
export function scaleDoubtfulLayersByQty(
  layers: readonly NestDoubtfulLayer[],
  qtyByPartId: ReadonlyMap<string, number>,
): NestDoubtfulLayer[] {
  return layers.map((d) => {
    if (!d.byPart || d.byPart.length === 0) return d;
    let closed = 0;
    let open = 0;
    let texts = 0;
    for (const bp of d.byPart) {
      const q = Math.max(0, qtyByPartId.get(bp.partId) ?? 0);
      closed += bp.closed * q;
      open += bp.open * q;
      texts += bp.texts * q;
    }
    return { ...d, closed, open, texts };
  });
}

// ============================================================================
// Windows-Valid, Unicode-Safe, Collision-Free Export Filenames (Item 3)
// ============================================================================

const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * Sanitize a single filename segment so it is valid on Windows, macOS, and Linux across all 13
 * Desk2D languages (preserving Unicode letters & digits like `æøå`, `äöüß`, `áéíóúñ`, `çğış`, `汉字`).
 */
export function sanitizeExportFileSegment(raw: string, fallback = 'desk2d', maxLen = 48): string {
  const cleaned = raw
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/[^\p{L}\p{N}\-_]+/gu, '_')
    .replace(/_+/g, '_')
    .replace(/^[_.\-\s]+|[_.\-\s]+$/g, '');
  let out = cleaned.slice(0, maxLen).replace(/[_.\-\s]+$/g, '');
  if (!out) out = fallback;
  if (WINDOWS_RESERVED_NAME_RE.test(out)) out = `${out}_`;
  return out;
}

/** Strip a trailing CAD extension (`.dxf`, `.dwg`, `.f2d`, `.svg`) before building an export stem. */
export function stripCadDocExtension(docName: string): string {
  return docName.trim().replace(/\.(?:dxf|dwg|f2d|svg)$/i, '');
}

export interface NestExportFileNameArgs {
  docName: string;
  /** Material name(s) to include when multiple materials exist (omitted for single-material drawings). */
  material?: string | readonly string[];
  /** Sheet suffix such as `'sheet_1'`, `'all_sheets'`, `'sheets'`, `'sheet-1'`. */
  suffix: string;
  /** File extension without leading dot (`'dxf'`, `'pdf'`, `'zip'`). */
  ext: string;
}

/**
 * Build a clean, Windows-safe, Unicode-preserving export filename.
 * Single-material drawings keep the exact `<base>_nested_<suffix>.<ext>` pattern;
 * multi-material exports include the sanitized material name(s).
 */
export function buildNestExportFileName(args: NestExportFileNameArgs): string {
  const base = sanitizeExportFileSegment(stripCadDocExtension(args.docName || ''), 'desk2d', 44);
  const matsRaw = Array.isArray(args.material)
    ? args.material.filter(Boolean)
    : typeof args.material === 'string' && args.material.trim()
      ? [args.material]
      : [];
  const matsUnique: string[] = [];
  const seen = new Set<string>();
  for (const m of matsRaw) {
    const seg = sanitizeExportFileSegment(m, 'material', 28);
    const lk = seg.toLowerCase();
    if (!seen.has(lk)) {
      seen.add(lk);
      matsUnique.push(seg);
    }
  }
  let matPart = '';
  if (matsUnique.length === 1) {
    matPart = `_${matsUnique[0]}`;
  } else if (matsUnique.length > 1 && matsUnique.length <= 3) {
    const joined = matsUnique.join('_');
    matPart = joined.length <= 48 ? `_${joined}` : `_${matsUnique.length}_materials`;
  } else if (matsUnique.length > 3) {
    matPart = `_${matsUnique.length}_materials`;
  }
  const cleanSuffix = sanitizeExportFileSegment(args.suffix, 'sheet', 24);
  const cleanExt = args.ext.replace(/^\.+/, '').toLowerCase() || 'dxf';
  let stem = `${base}${matPart}_nested_${cleanSuffix}`;
  if (WINDOWS_RESERVED_NAME_RE.test(stem)) stem = `${stem}_`;
  return `${stem}.${cleanExt}`;
}

const sessionExportedNestFileNames = new Set<string>();

/** Shared session registry so consecutive exports never collide or overwrite each other. */
export function getSessionExportedNestFileNames(): Set<string> {
  return sessionExportedNestFileNames;
}

/** Reset the session filename registry (used in unit tests). */
export function resetExportedNestFileNames(): void {
  sessionExportedNestFileNames.clear();
}

/**
 * Ensure a filename is case-insensitively unique against `used` (Windows filenames are case-insensitive).
 * First export keeps the exact desired name; subsequent exports append `_2`, `_3`, ... before the extension.
 */
export function allocateUniqueNestFileName(desired: string, used: Set<string> = sessionExportedNestFileNames): string {
  const lower = desired.toLowerCase();
  if (!used.has(lower)) {
    used.add(lower);
    return desired;
  }
  const dot = desired.lastIndexOf('.');
  const stem = dot > 0 ? desired.slice(0, dot) : desired;
  const ext = dot > 0 ? desired.slice(dot) : '';
  let n = 2;
  while (used.has(`${stem}_${n}${ext}`.toLowerCase())) n++;
  const unique = `${stem}_${n}${ext}`;
  used.add(unique.toLowerCase());
  return unique;
}
