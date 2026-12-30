import { PATH_NUMBER as NUM_RE, UNRESOLVED_PATH } from './svgPathData';
import { CASCADED, cssFontSize, cssStatements, INITIAL_EM, SvgStyleRules, visibilityValue, DISPLAY_WARNING, UNRESOLVED_DISPLAY } from './svgDisplay';
import { clipOpenPolylineToLoops, paintedLoops } from './pdfImporter';
import { solid } from './solidImport';
import { parseOpacity, unresolvedOpacity } from './svgOpacity';
import {
  booleanLoops2D,
  sampleArc,
  sampleBulgeLoopForFill,
  sampleEllipse,
  Matrix2D,
  matApply,
  matIdentity,
  matMultiply,
  Point2D,
  PolylineVertex,
  pt,
} from '@geom/index';
import {
  CadDocument,
  CadEntity,
  CadUnit,
  clipEntitiesToPolygon,
  createBlankDocument,
  createId,
  entityBBox,
  Layer,
} from '@core/index';
import {
  appendEllipseArc,
  ellipseEntityAngles,
  fitCurveToBulges,
  ParamEllipse,
  paramEllipse,
  pushBulgeVertex,
} from './svgCurveFit';
import { svgCapEm } from './svgExporter';

/**
 * FR-031: Pure TypeScript SVG Importer (SVGIMPORT) — ZERO external dependencies!
 * Spec-compliant cursor-based path parser (compact arc flags 01/10/00/11, uppercase E exponents),
 * physical unit + viewBox SVG 2 viewport transform, <defs>/<clipPath>/<mask> exclusion,
 * XML entity decoding, inline style & <g> stroke/fill inheritance, affine ellipse/text rotation,
 * and strict size/depth/entity caps.
 *
 * svg-import-kurver-01: curves (C, S, Q, T, non-circular A, rounded rectangles) become bulged polylines within
 * 0.01 mm of the mathematical curve at the chosen size (see svgCurveFit.ts); circular arcs are exact; a path that
 * draws a whole circle or ellipse, or one arc, becomes that object. `use`/`symbol` are expanded from the same
 * file only. The file is only read as text: nothing is fetched and no script runs.
 */

export interface SvgImportOptions {
  /** Browser SVG language decisions, also passed to the CAD worker (which has no DOM). */
  languageMatches?: ReadonlyMap<string, boolean>;
  /** Pixels per inch for files without a physical size (px or plain numbers). Default 96. */
  dpi?: number;
  /** Fixed drawing units per SVG user unit (overrides the file's own size and the dpi). */
  scale?: number;
  /** Uniform factor applied after the file's own size (the import dialog's typed width). */
  scaleFactor?: number;
  /** Wanted width of the imported geometry in mm; the height follows. */
  widthMm?: number;
  targetUnits?: CadUnit;
  defaultLayer?: string;
  /** Deprecated: curves are fitted to a tolerance now. Kept so old callers still type-check. */
  curveSteps?: number;
  maxEntities?: number;
  /** Cutting / nesting workflows operate on contours. */
  outlinesOnly?: boolean;
  /** Largest deviation from the curve in mm at the final size. Default 0.005 (half the 0.01 mm promise). */
  toleranceMm?: number;
}

/** What the file holds that the import does not bring in (or only as an outline). */
export interface SvgSkippedCounts {
  backgrounds: number;
  glyphs: number;
  /** Solid paint that could not be represented safely. */
  fills: number;
  /** Shapes painted with a gradient or pattern (`url(...)`). */
  gradients: number;
  images: number;
  invalidLengths: number;
  masks: number;
  clipPaths: number;
  /** Text set along a path. */
  textPaths: number;
  foreignObjects: number;
  /** Scripts are never run. */
  scripts: number;
  /** References to other files or the web: never loaded. */
  externalRefs: number;
}

export interface SvgImportResult {
  /** Plain data so worker and synchronous imports give the same refusal. */
  limit?: { kind: 'elements' | 'objects' | 'path work' | 'path commands' | 'vertices'; max: number };
  doc: CadDocument;
  entityCount: number;
  layersCreated: string[];
  warnings: string[];
  /** Size of the imported geometry in mm (after dpi, file size and scale factor). */
  sizeMm: { width: number; height: number };
  /** True when every imported length has its own physical size (invariant across dpi choices). */
  physical: boolean;
  /** The dpi used for px and unit-less sizes. */
  dpi: number;
  skipped: SvgSkippedCounts;
  /** Texts brought in as single-line text (the font is not kept). */
  fillCount: number;
  textCount: number;
}

export interface SvgSizeInfo {
  /** Page (viewport) width and height in mm as the file states them, or at `dpi`. */
  widthMm: number;
  heightMm: number;
  physical: boolean;
  dpi: number;
}

const UNIT_TO_MM: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
/** Elements whose content is never drawn where it stands. */
const NOT_DRAWN_TAGS = new Set([
  'defs', 'clippath', 'mask', 'symbol', 'pattern', 'marker', 'style', 'script', 'metadata', 'title', 'desc',
  'lineargradient', 'radialgradient', 'filter', 'font', 'font-face', 'sodipodi:namedview',
]);
/** Raw-text elements: their content is skipped up to the closing tag, so `<` inside them never makes a tag. */
const RAW_TEXT_TAGS = new Set(['script', 'style']);
// Source tags include the root and definitions. The second budget counts
// traversal below the root, including repeated visits through <use>.
const MAX_NODES = 500_000;
const MAX_USE_DEPTH = 16;
const MAX_CLIP_DEPTH = 16;
const MAX_ELEMENT_VISITS = 500_000;
const MAX_MEASURED_ELEMENTS = 400_000;
const MAX_SVG_LENGTH = 10_000_000;
const MAX_PATH_COMMANDS = 200_000;

class SvgLimitError extends Error {
  constructor(readonly limit: NonNullable<SvgImportResult['limit']>) {
    super(limit.kind === 'path work'
      ? 'SVG path processing limit exceeded. Simplify repeated paths or split the drawing.'
      : `SVG exceeds ${limit.max} ${limit.kind}. Split the drawing into smaller files.`);
  }
}

const emptySkipped = (): SvgSkippedCounts => ({
  backgrounds: 0, glyphs: 0, fills: 0, gradients: 0, invalidLengths: 0, images: 0, masks: 0, clipPaths: 0, textPaths: 0, foreignObjects: 0, scripts: 0, externalRefs: 0,
});

function decodeXmlEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, body: string) => {
    if (body === 'amp') return '&';
    if (body === 'lt') return '<';
    if (body === 'gt') return '>';
    if (body === 'quot') return '"';
    if (body === 'apos') return "'";
    if (body.startsWith('#x') || body.startsWith('#X')) {
      const cp = parseInt(body.slice(2), 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    }
    if (body.startsWith('#')) {
      const cp = parseInt(body.slice(1), 10);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    }
    return '';
  });
}

function matTranslate(tx: number, ty: number): Matrix2D {
  return { a: 1, b: 0, c: 0, d: 1, e: tx, f: ty };
}
function matScale(sx: number, sy: number): Matrix2D {
  return { a: sx, b: 0, c: 0, d: sy, e: 0, f: 0 };
}
function matRotate(deg: number, cx = 0, cy = 0): Matrix2D {
  const r = (deg * Math.PI) / 180;
  const c = Math.cos(r), s = Math.sin(r);
  const rot: Matrix2D = { a: c, b: s, c: -s, d: c, e: 0, f: 0 };
  return cx === 0 && cy === 0 ? rot : matMultiply(matTranslate(cx, cy), matMultiply(rot, matTranslate(-cx, -cy)));
}

function parseSvgTransform(attr: string | undefined): Matrix2D {
  if (!attr) return matIdentity();
  let m = matIdentity();
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]{0,200})\)/gi;
  let match: RegExpExecArray | null;
  let guard = 0;
  while ((match = re.exec(attr)) !== null && guard++ < 64) {
    const fn = match[1].toLowerCase();
    const nums = match[2].trim().split(/[\s,]+/).map(Number).filter(Number.isFinite);
    let next = matIdentity();
    if (fn === 'translate' && nums.length >= 1) next = matTranslate(nums[0], nums[1] ?? 0);
    else if (fn === 'scale' && nums.length >= 1) next = matScale(nums[0], nums[1] ?? nums[0]);
    else if (fn === 'rotate' && nums.length >= 1) next = matRotate(nums[0], nums[1] ?? 0, nums[2] ?? 0);
    else if (fn === 'matrix' && nums.length >= 6) next = { a: nums[0], b: nums[1], c: nums[2], d: nums[3], e: nums[4], f: nums[5] };
    else if (fn === 'skewx' && nums.length >= 1) next = { a: 1, b: 0, c: Math.tan((nums[0] * Math.PI) / 180), d: 1, e: 0, f: 0 };
    else if (fn === 'skewy' && nums.length >= 1) next = { a: 1, b: Math.tan((nums[0] * Math.PI) / 180), c: 0, d: 1, e: 0, f: 0 };
    m = matMultiply(m, next);
  }
  return m;
}

/** Bounded linear-time attribute parser (ReDoS-proof) */
function parseAttrs(tagContent: string): Record<string, string> {
  const attrs: Record<string, string> = Object.create(null) as Record<string, string>;
  let i = 0;
  const n = tagContent.length;
  while (i < n) {
    while (i < n && /\s/.test(tagContent[i])) i++;
    if (i >= n) break;
    const nameStart = i;
    while (i < n && /[a-zA-Z0-9_.:-]/.test(tagContent[i])) i++;
    const name = tagContent.slice(nameStart, i);
    if (!name) { i++; continue; }
    while (i < n && /\s/.test(tagContent[i])) i++;
    if (tagContent[i] !== '=') continue;
    i++;
    while (i < n && /\s/.test(tagContent[i])) i++;
    const q = tagContent[i];
    if (q !== '"' && q !== "'") continue;
    i++;
    const valStart = i;
    while (i < n && tagContent[i] !== q) i++;
    const rawVal = tagContent.slice(valStart, i);
    if (i < n) i++;
    if (name !== '__proto__' && name !== 'constructor' && name !== 'prototype') {
      attrs[name] = decodeXmlEntities(rawVal);
    }
  }
  return attrs;
}

function parseInlineStyle(styleStr: string | readonly string[] | undefined, standalone = false): Record<string, string> {
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  if (!styleStr) return out;
  let fontImportant = false;
  for (const decl of typeof styleStr === 'string' ? cssStatements(styleStr) : styleStr) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const k = decl.slice(0, colon).trim().toLowerCase();
    const v = decl.slice(colon + 1).trim();
    // Page inspection and text spans have no stylesheet traversal.
    if (standalone && (k === 'font-size' || k === 'font')) {
      const plain = v.replace(/!\s*important$/i, '').trimEnd();
      const important = plain !== v;
      if (fontImportant && !important) continue;
      const size = cssFontSize(plain, false, k === 'font');
      if (!size) continue;
      out['font-size'] = size;
      fontImportant = important;
    } else if (k && v && !CASCADED.test(k) && k !== '__proto__' && k !== 'constructor' && k !== 'prototype') out[k] = v;
  }
  return out;
}

/**
 * Single sizing rule for SVG lengths (shared by the outer page viewport and all inner elements):
 * - Physical units (mm, cm, in, pt, pc, and page-level m) always produce the same size in mm at every dpi.
 * - Unitless numbers and px follow the chosen dpi (25.4 / dpi mm per px), except inside a viewBox whose
 *   viewport box itself has a fixed physical size (where the viewBox defines the user-unit-to-mm scale).
 * - Percentages (%) inherit physical invariance from their reference viewport axis (or diagonal for r and
 *   stroke-width); em and ex inherit it from the computed font-size. Zero is invariant at every dpi.
 * - Mixed files (e.g. mm on <svg> without a viewBox, unitless or px shapes inside): physical lengths stay
 *   invariant while unitless/px lengths follow dpi, so result.physical is false and dpi only scales the
 *   unitless/px lengths.
 */
interface ResolvedLength {
  /** Length in the current SVG user coordinate system. */
  value: number;
  /** True when this length yields the same size in mm regardless of the chosen dpi. */
  physical: boolean;
}

// CSS Values §6: font metrics are unavailable in this importer, so use the specified 0.5em fallback for ex.
const INVALID_LENGTH = Symbol('invalid SVG length');

function resolveLength(
  raw: string | undefined,
  basis: number,
  basisPhysical: boolean,
  em: number,
  emPhysical: boolean,
  dpiCoupled: boolean,
  dpi: number,
  allowMetres = false,
): ResolvedLength {
  if (raw === undefined) return { value: 0, physical: true };
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)\s*(%|mm|cm|m|in|pt|pc|px|em|ex)?$/i.exec(raw.trim());
  if (!match) throw INVALID_LENGTH;
  let n = Number(match[1]);
  const unit = match[2]?.toLowerCase();
  if (unit === 'm' && !allowMetres) throw INVALID_LENGTH;
  const pxPerIn = dpiCoupled ? dpi : 96;
  let physical = !dpiCoupled;
  switch (unit) {
    case '%':
      if (!Number.isFinite(basis)) throw INVALID_LENGTH;
      n = (n / 100) * basis;
      physical = !dpiCoupled || basisPhysical;
      break;
    case 'mm': n *= pxPerIn / 25.4; physical = true; break;
    case 'cm': n *= pxPerIn / 2.54; physical = true; break;
    case 'm':  n *= pxPerIn / 0.0254; physical = true; break;
    case 'in': n *= pxPerIn; physical = true; break;
    case 'pt': n *= pxPerIn / 72; physical = true; break;
    case 'pc': n *= pxPerIn / 6; physical = true; break;
    case 'em': n *= em; physical = !dpiCoupled || emPhysical; break;
    case 'ex': n *= em / 2; physical = !dpiCoupled || emPhysical; break;
  }
  if (!Number.isFinite(n)) throw INVALID_LENGTH;
  if (n === 0) physical = true;
  return { value: n, physical };
}

// A rectangle has no intrinsic size. An explicit CSS auto resets the attribute.
function rectSize(value: string | undefined) {
  return value === 'auto' ? undefined : value;
}

/** The outer page has no containing viewport in a standalone file. A percentage there
 * provides no absolute page size, but a viewBox can still supply the user space. */
function pageLength(raw: string | undefined, dpi: number, em: number, emPhysical: boolean, dpiCoupled: boolean) {
  if (raw === undefined || raw.trim() === 'auto') return null;
  if (raw.trim().endsWith('%')) {
    resolveLength(raw, 100, false, em, emPhysical, dpiCoupled, dpi); // Validate it even when the containing size is unknown.
    return null;
  }
  const r = resolveLength(raw, NaN, false, em, emPhysical, dpiCoupled, dpi, true);
  return { units: r.value, mm: (r.value * 25.4) / (dpiCoupled ? dpi : 96), hasPhysicalUnit: r.physical };
}

function computedFontSize(
  raw: string | undefined,
  inherited: number | undefined,
  inheritedPhysical: boolean,
  dpiCoupled: boolean,
  dpi: number,
): { value: number | undefined; physical: boolean } {
  if (raw === undefined || raw === 'inherit') {
    return { value: inherited, physical: inherited !== undefined ? inheritedPhysical : !dpiCoupled };
  }
  const em = inherited ?? INITIAL_EM;
  const emPhysical = inherited !== undefined ? inheritedPhysical : !dpiCoupled;
  const r = resolveLength(raw, em, emPhysical, em, emPhysical, dpiCoupled, dpi);
  return { value: r.value, physical: r.physical };
}

function viewBox(attrs: Record<string, string>): number[] | null {
  const box = attrs.viewBox?.trim().split(/[\s,]+/).map(Number);
  return box?.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0 ? box : null;
}

function sanitizeColor(raw: string | undefined): string | null {
  if (!raw) return null;
  const s = raw.trim();
  if (!s || s === 'none' || s === 'transparent' || s === 'currentColor' || s.startsWith('url(')) return null;
  if (/^#[0-9a-fA-F]{3,6}$/.test(s)) return s;
  if (/^[a-zA-Z]{3,20}$/.test(s)) return s;
  if (/^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$/i.test(s)) return s;
  return null;
}


// ---------------------------------------------------------------- element tree

interface SvgNode {
  parent?: SvgNode;
  selectorTag?: string;
  tag: string;
  attrs: Record<string, string>;
  children: SvgNode[];
  /** Resolve a switch once even when many use instances reference it. */
  selected?: SvgNode | null;
  condition?: boolean | null;
  /** Raw content of a <text> element. */
  inner?: string;
}

// navigator.language can differ from the language used to draw an SVG. Ask the
// renderer about each distinct list once, in a single layout. Only set a language
// attribute on synthetic shapes. Never attach markup or references from the file.
export function svgLanguageMatches(text: string): Map<string, boolean> | undefined {
  if (typeof document === 'undefined' || text.length > 10_000_000 || !text.includes('systemLanguage')) return;
  const matches = new Map<string, boolean>();
  const tests = new Map<string, SVGSwitchElement>();
  const ns = 'http://www.w3.org/2000/svg';
  let host: HTMLElement | undefined;
  try {
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', '0');
    svg.setAttribute('height', '0');
    for (const attr of text.matchAll(/\ssystemLanguage\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const raw = attr[1] ?? attr[2];
      if (raw.length > 4096) continue;
      const language = decodeXmlEntities(raw);
      if (!language.trim() || tests.has(language)) continue;
      const test = document.createElementNS(ns, 'switch');
      const first = document.createElementNS(ns, 'rect');
      first.setAttribute('width', '1');
      first.setAttribute('height', '1');
      const fallback = first.cloneNode() as SVGRectElement;
      fallback.setAttribute('x', '2');
      first.setAttribute('systemLanguage', language);
      test.append(first, fallback);
      svg.append(test);
      tests.set(language, test);
      // Bound the extra DOM work on untrusted input. Unmeasured lists stay unknown.
      if (tests.size === 256) break;
    }
    if (!tests.size) return matches;
    host = document.createElement('div');
    host.style.position = 'absolute';
    host.attachShadow({ mode: 'closed' }).append(svg);
    document.body.append(host);
    for (const [language, test] of tests) {
      const box = test.getBBox();
      if (box.width === 1 && (box.x === 0 || box.x === 2)) matches.set(language, box.x === 0);
    }
  } catch {
    // Missing layout support is not evidence that the fallback should be drawn.
    matches.clear();
  } finally {
    host?.remove();
  }
  return matches;
}

function svgCondition(
  { requiredExtensions, systemLanguage }: SvgNode['attrs'], matches?: ReadonlyMap<string, boolean>,
): boolean | null {
  if (requiredExtensions !== undefined && !requiredExtensions.trim().split(/\s+/).every(
    ext => ext === 'http://www.w3.org/1999/xhtml' || ext === 'http://www.w3.org/1998/Math/MathML',
  )) return false;
  if (systemLanguage === undefined) return true;
  if (!systemLanguage.trim()) return false;
  if (matches) return matches.get(systemLanguage) ?? null;
  // Headless callers have only the runtime locale.
  const primary = globalThis.navigator?.language?.split('-', 1)[0].toLowerCase();
  if (!primary) return null;
  return systemLanguage.split(',').some(tag => tag.trim().split('-', 1)[0].toLowerCase() === primary);
}

/** Index of the `>` that ends the tag starting after `from`, skipping quoted attribute values. */
function tagEnd(text: string, from: number): number {
  let q = '';
  for (let i = from; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === q) q = '';
    } else if (ch === '"' || ch === "'") q = ch;
    else if (ch === '>') return i;
  }
  return -1;
}

/**
 * Read the markup into a small element tree. Only text is read: entities other than the five XML ones and
 * character references are dropped, a DOCTYPE's internal subset is skipped, so nothing is ever fetched.
 */
// Detect explicit length units while tokenizing, ignoring comments, path data and metadata text.
const LENGTH_WITH_UNIT = /\s(?:x[12]?|y[12]?|c[xy]|d[xy]|r[xy]?|width|height|font-size|stroke-width)\s*=\s*["']\s*[+.\deE-]+\s*(?:%|(?:mm|cm|in|pt|pc|px|em|ex)\b)/i;
const STYLE_LENGTH_WITH_UNIT = /(?:font-size|stroke-width)\s*:\s*[+.\deE-]+\s*(?:%|(?:mm|cm|in|pt|pc|px|em|ex)\b)/i;

function parseSvgTree(text: string, skipped: SvgSkippedCounts) {
  let unitless = true;
  const root: SvgNode = { tag: '#root', attrs: Object.create(null) as Record<string, string>, children: [] };
  const stack: SvgNode[] = [root];
  const ids = new Map<string, SvgNode>();
  const styleRules = new SvgStyleRules(
    /<(?:svg:)?circle\b/i.test(text), /<(?:svg:)?ellipse\b/i.test(text), /<(?:svg:)?rect\b/i.test(text),
    // Leave font-only stylesheets alone on drawings without relative lengths.
    /[\d.]\s*(?:em|ex)\b|&#|\\/i.test(text),
    /<(?:svg:)?path\b/i.test(text),
  );
  let inertDepth = 0;
  const n = text.length;
  let cursor = 0;
  let count = 0;
  while (cursor < n) {
    const lt = text.indexOf('<', cursor);
    if (lt < 0) break;
    if (text.startsWith('<!--', lt)) {
      const e = text.indexOf('-->', lt + 4);
      cursor = e < 0 ? n : e + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const e = text.indexOf(']]>', lt + 9);
      cursor = e < 0 ? n : e + 3;
      continue;
    }
    if (text.startsWith('<!', lt) || text.startsWith('<?', lt)) {
      const gt = text.indexOf('>', lt + 2);
      const bracket = text.indexOf('[', lt + 2);
      if (bracket >= 0 && (gt < 0 || bracket < gt)) {
        const close = text.indexOf(']', bracket);
        const after = close < 0 ? -1 : text.indexOf('>', close);
        cursor = after < 0 ? n : after + 1;
      } else cursor = gt < 0 ? n : gt + 1;
      continue;
    }
    const gt = tagEnd(text, lt + 1);
    if (gt < 0) break;
    cursor = gt + 1;
    const inside = text.slice(lt + 1, gt).trim();
    if (!inside) continue;
    const isClose = inside.startsWith('/');
    const selfClosing = inside.endsWith('/');
    const body = inside.slice(isClose ? 1 : 0, selfClosing ? -1 : undefined).trim();
    const spaceIdx = body.search(/\s/);
    let tag = (spaceIdx < 0 ? body : body.slice(0, spaceIdx)).toLowerCase();
    if (tag.startsWith('svg:')) tag = tag.slice(4);
    if (isClose) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === tag) {
          stack.length = i;
          if (i < inertDepth) inertDepth = 0;
          break;
        }
      }
      continue;
    }
    if (++count > MAX_NODES) throw new SvgLimitError({ kind: 'elements', max: MAX_NODES });
    const node: SvgNode = { tag, attrs: parseAttrs(spaceIdx < 0 ? '' : body.slice(spaceIdx + 1)), children: [] };
    if (unitless && (LENGTH_WITH_UNIT.test(body) || STYLE_LENGTH_WITH_UNIT.test(node.attrs.style ?? ''))) unitless = false;
    if (stack.length > 1) node.parent = stack[stack.length - 1];
    stack[stack.length - 1].children.push(node);
    const id = node.attrs.id;
    if (id && !ids.has(id)) ids.set(id, node);
    if (tag === 'script') skipped.scripts++;
    if (selfClosing) continue;
    if (RAW_TEXT_TAGS.has(tag)) {
      const re = new RegExp(`</(?:svg:)?${tag}\\s*>`, 'gi');
      re.lastIndex = cursor;
      const m = re.exec(text);
      if (tag === 'style' && m && !inertDepth && (!node.attrs.type || /^text\/css$/i.test(node.attrs.type.trim()))) {
        const raw = text.slice(cursor, m.index).trim();
        const css = raw.startsWith('<![CDATA[') && raw.endsWith(']]>') ? raw.slice(9, -3) : decodeXmlEntities(raw);
        styleRules.add(css, node.attrs.media?.trim());
      }
      cursor = m ? m.index + m[0].length : n;
    } else if (tag === 'text') {
      const re = /<\/(?:svg:)?text\s*>/gi;
      re.lastIndex = cursor;
      const m = re.exec(text);
      node.inner = text.slice(cursor, m ? m.index : n);
      if (unitless && (LENGTH_WITH_UNIT.test(node.inner) || STYLE_LENGTH_WITH_UNIT.test(node.inner))) unitless = false;
      cursor = m ? m.index + m[0].length : n;
    } else {
      stack.push(node);
      if (!inertDepth && (tag === 'metadata' || tag === 'foreignobject')) inertDepth = stack.length;
    }
  }
  return { root, ids, unitless, styleRules };
}

// ---------------------------------------------------------------- path data

type PathSeg =
  | { k: 'L'; x: number; y: number }
  | { k: 'C'; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { k: 'Q'; x1: number; y1: number; x: number; y: number }
  | { k: 'A'; rx: number; ry: number; rot: number; fa: number; fs: number; x: number; y: number };

interface SubPath {
  x0: number;
  y0: number;
  segs: PathSeg[];
  closed: boolean;
}

// Only source coordinates can be shared. Transformed vertices, paint and bounds
// belong to the current visit (including measurements and clip paths).
interface SourceContour {
  readonly x0: number;
  readonly y0: number;
  readonly segs: readonly Readonly<PathSeg>[];
  readonly closed: boolean;
}

interface ParsedPath {
  readonly subpaths: readonly SourceContour[];
  readonly truncated: boolean;
  readonly commands: number;
}

/**
 * Spec-compliant cursor-based SVG 2 path parser into exact segments (no sampling):
 * handles compact arc flags (`A 10 10 0 0120,0`), `[eE]` exponents, and guarantees forward progress on every step.
 */
function parseSvgPathSegments(d: string, maxCmds = MAX_PATH_COMMANDS): ParsedPath {
  const n = d.length;
  let pos = 0;
  const skipSep = () => {
    while (pos < n) {
      const c = d.charCodeAt(pos);
      if (c === 44 || c === 32 || c === 9 || c === 10 || c === 13 || c === 12) pos++;
      else break;
    }
  };
  const readNum = (): number | null => {
    skipSep();
    if (pos >= n) return null;
    NUM_RE.lastIndex = pos;
    const m = NUM_RE.exec(d);
    if (!m) return null;
    const val = Number(m[0]);
    if (!Number.isFinite(val)) return null;
    pos += m[0].length;
    return val;
  };
  const readFlag = (): number | null => {
    skipSep();
    if (pos < n && (d[pos] === '0' || d[pos] === '1')) return Number(d[pos++]);
    return null;
  };
  const peekIsNum = (): boolean => {
    skipSep();
    return pos < n && /[0-9.+-]/.test(d[pos]);
  };

  const subpaths: SubPath[] = [];
  let cur: SubPath | null = null;
  let cx = 0, cy = 0, sx = 0, sy = 0, lastCtrlX = 0, lastCtrlY = 0;
  let cmd = '';
  let lastCmd = '';
  let guard = 0;
  let truncated = false;

  const flush = (closed: boolean) => {
    if (cur && cur.segs.length > 0) {
      cur.closed = closed;
      subpaths.push(cur);
    }
    cur = null;
  };
  // SVG 2 §9.3.3: a drawing command after Z without an M starts a new subpath at the closed subpath's start.
  const seg = (s: PathSeg) => {
    cur?.segs.push(s);
  };

  while (pos < n) {
    skipSep();
    if (pos >= n) break;
    if (++guard > maxCmds) {
      truncated = true;
      break;
    }
    const beforePos = pos;
    if (/[a-zA-Z]/.test(d[pos])) {
      cmd = d[pos++];
    } else if (cmd) {
      if (cmd === 'M') cmd = 'L';
      else if (cmd === 'm') cmd = 'l';
      else if (cmd === 'Z' || cmd === 'z') break; // stray numbers after Z without new command -> stop safely
    } else {
      break;
    }
    const rel = cmd === cmd.toLowerCase();
    const up = cmd.toUpperCase();
    const ox = rel ? cx : 0, oy = rel ? cy : 0;

    if (up === 'Z') {
      flush(true);
      cx = sx;
      cy = sy;
      lastCmd = cmd;
      continue;
    }
    if (up !== 'M' && !cur) {
      // Seeded before the command moves the current point.
      cur = { x0: cx, y0: cy, segs: [], closed: false };
      sx = cx;
      sy = cy;
    }
    if (up === 'M') {
      const x = readNum(), y = readNum();
      if (x === null || y === null) break;
      flush(false);
      cx = x + ox;
      cy = y + oy;
      sx = cx;
      sy = cy;
      cur = { x0: cx, y0: cy, segs: [], closed: false };
      lastCmd = cmd;
      cmd = rel ? 'l' : 'L';
      while (peekIsNum()) {
        if (++guard > maxCmds) {
          truncated = true;
          break;
        }
        const lx = readNum(), ly = readNum();
        if (lx === null || ly === null) break;
        cx = lx + (rel ? cx : 0);
        cy = ly + (rel ? cy : 0);
        seg({ k: 'L', x: cx, y: cy });
      }
      if (truncated) break;
    } else if (up === 'L') {
      const x = readNum(), y = readNum();
      if (x === null || y === null) break;
      cx = x + ox;
      cy = y + oy;
      seg({ k: 'L', x: cx, y: cy });
      lastCmd = cmd;
    } else if (up === 'H') {
      const x = readNum();
      if (x === null) break;
      cx = x + ox;
      seg({ k: 'L', x: cx, y: cy });
      lastCmd = cmd;
    } else if (up === 'V') {
      const y = readNum();
      if (y === null) break;
      cy = y + oy;
      seg({ k: 'L', x: cx, y: cy });
      lastCmd = cmd;
    } else if (up === 'C' || up === 'S') {
      let x1: number | null, y1: number | null;
      if (up === 'C') {
        x1 = readNum();
        y1 = readNum();
        if (x1 === null || y1 === null) break;
        x1 += ox;
        y1 += oy;
      } else {
        const smooth = lastCmd.toUpperCase() === 'C' || lastCmd.toUpperCase() === 'S';
        x1 = smooth ? 2 * cx - lastCtrlX : cx;
        y1 = smooth ? 2 * cy - lastCtrlY : cy;
      }
      const x2 = readNum(), y2 = readNum(), x = readNum(), y = readNum();
      if (x2 === null || y2 === null || x === null || y === null) break;
      const s: PathSeg = { k: 'C', x1, y1, x2: x2 + ox, y2: y2 + oy, x: x + ox, y: y + oy };
      seg(s);
      lastCtrlX = s.x2;
      lastCtrlY = s.y2;
      cx = s.x;
      cy = s.y;
      lastCmd = cmd;
    } else if (up === 'Q' || up === 'T') {
      let x1: number | null, y1: number | null;
      if (up === 'Q') {
        x1 = readNum();
        y1 = readNum();
        if (x1 === null || y1 === null) break;
        x1 += ox;
        y1 += oy;
      } else {
        const smooth = lastCmd.toUpperCase() === 'Q' || lastCmd.toUpperCase() === 'T';
        x1 = smooth ? 2 * cx - lastCtrlX : cx;
        y1 = smooth ? 2 * cy - lastCtrlY : cy;
      }
      const x = readNum(), y = readNum();
      if (x === null || y === null) break;
      seg({ k: 'Q', x1, y1, x: x + ox, y: y + oy });
      lastCtrlX = x1;
      lastCtrlY = y1;
      cx = x + ox;
      cy = y + oy;
      lastCmd = cmd;
    } else if (up === 'A') {
      const rx = readNum(), ry = readNum(), rot = readNum();
      const fa = readFlag(), fs = readFlag();
      const x = readNum(), y = readNum();
      if (rx === null || ry === null || rot === null || fa === null || fs === null || x === null || y === null) break;
      seg({ k: 'A', rx, ry, rot, fa, fs, x: x + ox, y: y + oy });
      cx = x + ox;
      cy = y + oy;
      lastCmd = cmd;
    } else {
      break;
    }
    if (pos === beforePos) break; // Guaranteed forward-progress guard
  }
  flush(false);
  // Even a whitespace-only path needs a cache entry and a visit.
  return { subpaths, truncated, commands: Math.max(1, guard) };
}

/** SVG endpoint arc → centre form in user space (SVG 2 implementation notes B.2.4), or null for a straight line. */
function arcCenter(x1: number, y1: number, s: Extract<PathSeg, { k: 'A' }>) {
  let rx = Math.abs(s.rx);
  let ry = Math.abs(s.ry);
  if (rx < 1e-12 || ry < 1e-12) return null;
  const phi = (s.rot * Math.PI) / 180;
  const cosPhi = Math.cos(phi), sinPhi = Math.sin(phi);
  const dx2 = (x1 - s.x) / 2, dy2 = (y1 - s.y) / 2;
  const x1p = cosPhi * dx2 + sinPhi * dy2;
  const y1p = -sinPhi * dx2 + cosPhi * dy2;
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) {
    const sq = Math.sqrt(lam);
    rx *= sq;
    ry *= sq;
  }
  const rx2 = rx * rx, ry2 = ry * ry;
  const num = Math.max(0, rx2 * ry2 - rx2 * y1p * y1p - ry2 * x1p * x1p);
  const den = rx2 * y1p * y1p + ry2 * x1p * x1p;
  const coef = (s.fa === s.fs ? -1 : 1) * (den > 1e-300 ? Math.sqrt(num / den) : 0);
  const cxp = coef * ((rx * y1p) / ry);
  const cyp = coef * (-(ry * x1p) / rx);
  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + s.x) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + s.y) / 2;
  const ang = (ux: number, uy: number, vx: number, vy: number) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const th1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dth = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!s.fs && dth > 0) dth -= Math.PI * 2;
  if (s.fs && dth < 0) dth += Math.PI * 2;
  return { cx, cy, rx, ry, cosPhi, sinPhi, th1, dth };
}

// ---------------------------------------------------------------- viewport

interface Viewport {
  invalid?: boolean;
  fontSize?: number;
  fontSizePhysical: boolean;
  vbMinX: number;
  vbMinY: number;
  vbW: number;
  vbH: number;
  widthPhysical: boolean;
  heightPhysical: boolean;
  dpiCoupled: boolean;
  userToMmX: number;
  userToMmY: number;
  offsetMmX: number;
  offsetMmY: number;
  viewportHeightMm: number;
  pageWidthMm: number;
  pageHeightMm: number;
  physical: boolean;
}

/** Only the outer page participates in this cascade. Keep the last valid declaration
 * at the highest priority per axis, falling back to the presentation attribute. */
function inlinePageSize(style: string) {
  const size: { width?: string; height?: string } = {};
  const important = new Set<string>();
  const dimension = /^(width|height)\s*:\s*(auto|[+]?(?:\d*\.\d+|\d+)(?:e[+-]?\d+)?(?:mm|cm|in|pt|pc|q|px|em|ex|%)?)\s*(!\s*important)?$/;
  // Semicolons in strings, comments and functions do not start new declarations.
  let start = 0, depth = 0, quote = '', prefix = '';
  for (let i = 0; i <= style.length; i++) {
    const c = style[i];
    if (c === '\\') { i++; continue; }
    if (quote) { if (c === quote) quote = ''; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '/' && style[i + 1] === '*') {
      const end = style.indexOf('*/', i + 2);
      prefix += style.slice(start, i) + ' ';
      i = end < 0 ? style.length - 1 : end + 1;
      start = i + 1;
      continue;
    }
    if (c === '(' || c === '[' || c === '{') depth++;
    if (depth && (c === ')' || c === ']' || c === '}')) depth--;
    if (depth || (c !== ';' && i !== style.length)) continue;
    const decl = (prefix + style.slice(start, i)).trim().toLowerCase();
    prefix = '';
    start = i + 1;
    const match = dimension.exec(decl);
    if (!match) continue;
    const [, axis, value, priority] = match;
    if (important.has(axis) && !priority) continue;
    const number = parseFloat(value);
    // On the SVG root, unitless width and height follow the same pixel scale
    // as presentation attributes. pageLength already applies the chosen dpi.
    if (value !== 'auto' && !Number.isFinite(number)) continue;
    if (priority) important.add(axis);
    size[axis as 'width' | 'height'] = value.endsWith('q') ? String(number / 4) + 'mm' : value;
  }
  return size;
}

/** SVG 2 viewport transform: physical width/height, viewBox and preserveAspectRatio (default xMidYMid meet) → mm. */
function svgViewport(svgAttrs: Record<string, string> | null, dpi: number, explicitScale = false, rootStyle?: Record<string, string>): Viewport {
  const v: Viewport = {
    fontSizePhysical: false,
    vbMinX: 0, vbMinY: 0, vbW: 0, vbH: 0,
    widthPhysical: false, heightPhysical: false,
    dpiCoupled: !explicitScale,
    userToMmX: 25.4 / dpi, userToMmY: 25.4 / dpi,
    offsetMmX: 0, offsetMmY: 0, viewportHeightMm: 0,
    pageWidthMm: 0, pageHeightMm: 0, physical: false,
  };
  if (!svgAttrs) return v;
  const pageDpiCoupled = !explicitScale;
  const style = rootStyle ?? parseInlineStyle(svgAttrs.style, true);
  const rawFontSize = style['font-size'] ?? svgAttrs['font-size'];
  const vb = viewBox(svgAttrs);
  const page = svgAttrs.style ? inlinePageSize(svgAttrs.style) : undefined;
  let physW, physH;
  try {
    const pageFs = computedFontSize(rawFontSize, undefined, !pageDpiCoupled, pageDpiCoupled, dpi);
    const em = pageFs.value ?? INITIAL_EM;
    const emPhysical = pageFs.value !== undefined ? pageFs.physical : !pageDpiCoupled;
    physW = pageLength(page?.width ?? svgAttrs.width, dpi, em, emPhysical, pageDpiCoupled);
    physH = pageLength(page?.height ?? svgAttrs.height, dpi, em, emPhysical, pageDpiCoupled);
  } catch (error) {
    if (error !== INVALID_LENGTH) throw error;
    v.invalid = true;
    return v;
  }
  const hasPhys = Boolean((physW && physW.mm > 0 && physW.hasPhysicalUnit) || (physH && physH.mm > 0 && physH.hasPhysicalUnit));
  const hasNonPhys = Boolean((physW && physW.mm > 0 && !physW.hasPhysicalUnit) || (physH && physH.mm > 0 && !physH.hasPhysicalUnit));
  v.physical = hasPhys && !hasNonPhys;
  const parRaw = (svgAttrs.preserveAspectRatio ?? 'xMidYMid meet').trim().split(/\s+/);
  const parAlign = parRaw[0] || 'xMidYMid';
  const parMeetSlice = parRaw[1] || 'meet';
  if (vb) {
    [v.vbMinX, v.vbMinY, v.vbW, v.vbH] = vb;
    v.dpiCoupled = !explicitScale && !v.physical;
    v.widthPhysical = !v.dpiCoupled;
    v.heightPhysical = !v.dpiCoupled;
    if (physW && physW.mm > 0 && physH && physH.mm > 0) {
      v.viewportHeightMm = physH.mm;
      const sx = physW.mm / v.vbW;
      const sy = physH.mm / v.vbH;
      if (parAlign === 'none') {
        v.userToMmX = sx;
        v.userToMmY = sy;
      } else {
        const uniform = parMeetSlice === 'slice' ? Math.max(sx, sy) : Math.min(sx, sy);
        v.userToMmX = uniform;
        v.userToMmY = uniform;
        const extraW = physW.mm - v.vbW * uniform;
        const extraH = physH.mm - v.vbH * uniform;
        if (parAlign.startsWith('xMid')) v.offsetMmX = extraW * 0.5;
        else if (parAlign.startsWith('xMax')) v.offsetMmX = extraW;
        if (parAlign.endsWith('YMid')) v.offsetMmY = extraH * 0.5;
        else if (parAlign.endsWith('YMax')) v.offsetMmY = extraH;
      }
      v.pageWidthMm = physW.mm;
      v.pageHeightMm = physH.mm;
    } else if (physW && physW.mm > 0) {
      v.userToMmX = v.userToMmY = physW.mm / v.vbW;
      v.viewportHeightMm = v.vbH * v.userToMmY;
      v.pageWidthMm = physW.mm;
      v.pageHeightMm = v.viewportHeightMm;
    } else if (physH && physH.mm > 0) {
      v.userToMmX = v.userToMmY = physH.mm / v.vbH;
      v.viewportHeightMm = physH.mm;
      v.pageWidthMm = v.vbW * v.userToMmX;
      v.pageHeightMm = physH.mm;
    } else {
      v.viewportHeightMm = v.vbH * v.userToMmY;
      v.pageWidthMm = v.vbW * v.userToMmX;
      v.pageHeightMm = v.viewportHeightMm;
    }
  } else {
    // Without a viewBox one user unit is one px (25.4 / dpi mm); physical lengths convert via dpi so they stay invariant.
    v.dpiCoupled = !explicitScale;
    v.vbW = physW?.units ?? 0;
    v.vbH = physH?.units ?? 0;
    v.widthPhysical = Boolean(physW && physW.mm > 0 && physW.hasPhysicalUnit);
    v.heightPhysical = Boolean(physH && physH.mm > 0 && physH.hasPhysicalUnit);
    v.viewportHeightMm = physH?.mm ?? 0;
    v.pageWidthMm = physW?.mm ?? 0;
    v.pageHeightMm = physH?.mm ?? 0;
  }
  try {
    const rootFs = computedFontSize(rawFontSize, undefined, !v.dpiCoupled, v.dpiCoupled, dpi);
    v.fontSize = rootFs.value;
    v.fontSizePhysical = rootFs.physical;
  } catch (error) {
    if (error !== INVALID_LENGTH) throw error;
    v.invalid = true;
  }
  return v;
}

/** Matrix that maps a viewBox into a box of w × h user units (nested <svg>, <symbol> via <use>). */
function viewBoxMatrix(attrs: Record<string, string>, vb: number[], w: number, h: number): Matrix2D {
  const [minX, minY, vw, vh] = vb;
  const par = (attrs.preserveAspectRatio ?? 'xMidYMid meet').trim().split(/\s+/);
  const align = par[0] || 'xMidYMid';
  let sx = w / vw, sy = h / vh, tx = 0, ty = 0;
  if (align !== 'none') {
    const s = (par[1] || 'meet') === 'slice' ? Math.max(sx, sy) : Math.min(sx, sy);
    sx = sy = s;
    const extraW = w - vw * s, extraH = h - vh * s;
    if (align.startsWith('xMid')) tx = extraW / 2;
    else if (align.startsWith('xMax')) tx = extraW;
    if (align.endsWith('YMid')) ty = extraH / 2;
    else if (align.endsWith('YMax')) ty = extraH;
  }
  return { a: sx, b: 0, c: 0, d: sy, e: tx - minX * sx, f: ty - minY * sy };
}

function findRootSvg(root: SvgNode): SvgNode | null {
  for (const c of root.children) if (c.tag === 'svg') return c;
  return null;
}

/** Page size of an SVG in mm before it is imported (for the import dialog). */
export function inspectSvgSize(svgText: string, dpi = 96): SvgSizeInfo {
  const open = /<(?:svg:)?svg\b/i.exec(svgText);
  let attrs: Record<string, string> | null = null;
  if (open) {
    const gt = tagEnd(svgText, open.index + 1);
    if (gt > 0) attrs = parseAttrs(svgText.slice(open.index + open[0].length, gt).replace(/\/\s*$/, ''));
  }
  const v = svgViewport(attrs, dpi);
  return { widthMm: v.pageWidthMm, heightMm: v.pageHeightMm, physical: v.physical, dpi };
}

const isNone = (v: string | undefined) => {
  const s = v?.trim().toLowerCase();
  return s === 'none' || s === 'transparent';
};
const isUrl = (v: string | undefined) => Boolean(v && /^\s*url\(/i.test(v));
const isExternalHref = (href: string) => {
  const h = href.trim();
  return h.length > 0 && !h.startsWith('#') && !/^data:/i.test(h);
};

/** CAD stores a text run at its first glyph. Validate the rest of the coordinate list too. */
function firstCoord(
  raw: string | undefined,
  basis: number,
  basisPhysical: boolean,
  em: number,
  emPhysical: boolean,
  dpiCoupled: boolean,
  dpi: number,
): ResolvedLength {
  if (raw === undefined) return { value: 0, physical: true };
  const values = raw.trim().split(/[\s,]+/);
  const first = resolveLength(values[0], basis, basisPhysical, em, emPhysical, dpiCoupled, dpi);
  for (let i = 1; i < values.length; i++) resolveLength(values[i], basis, basisPhysical, em, emPhysical, dpiCoupled, dpi);
  return first;
}

interface SvgTextLine {
  x: number;
  y: number;
  xPhysical: boolean;
  yPhysical: boolean;
  text: string;
  fontSize?: number;
  fontSizePhysical?: boolean;
  fontFamily?: string;
}

/**
 * Split the content of an SVG `<text>` into its rendered lines. A `<tspan>` with its own `x` or `y` starts a new
 * line (the usual way exporters write multi-line labels such as a room name over its area); other tspans run on.
 */
function svgTextLines(
  inner: string,
  x0: ResolvedLength,
  y0: ResolvedLength,
  ctx: WalkCtx,
  dpi: number,
  skipped: SvgSkippedCounts,
): SvgTextLine[] {
  const lines: SvgTextLine[] = [{ x: x0.value, y: y0.value, xPhysical: x0.physical, yPhysical: y0.physical, text: '' }];
  const re = /<(?:svg:)?tspan\b([^>]*?)(\/?)>|<\/(?:svg:)?tspan\s*>|<[^>]*>|([^<]+)/gi;
  const fonts: Array<{ value: number | undefined; physical: boolean }> = [{ value: ctx.fontSize, physical: ctx.fontSizePhysical }];
  let skipDepth = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner))) {
    const cur = lines[lines.length - 1];
    if (m[0].startsWith('</') && /^<\/(?:svg:)?tspan\b/i.test(m[0])) {
      if (skipDepth) skipDepth--;
      else if (fonts.length > 1) fonts.pop();
    } else if (skipDepth) {
      if (m[1] !== undefined && !m[2]) skipDepth++;
    } else if (m[3] !== undefined) {
      cur.text += decodeXmlEntities(m[3]);
    } else if (m[1] !== undefined && !m[2]) {
      const a = parseAttrs(m[1]);
      const st = parseInlineStyle(a.style, true);
      try {
        const parentFont = fonts[fonts.length - 1];
        const font = computedFontSize(st['font-size'] ?? a['font-size'], parentFont.value, parentFont.physical, ctx.dpiCoupled, dpi);
        const em = font.value ?? INITIAL_EM;
        const emPhysical = font.value !== undefined ? font.physical : !ctx.dpiCoupled;
        const dx = firstCoord(a.dx, ctx.width, ctx.widthPhysical, em, emPhysical, ctx.dpiCoupled, dpi);
        const ax = a.x === undefined ? { value: cur.x, physical: cur.xPhysical } : firstCoord(a.x, ctx.width, ctx.widthPhysical, em, emPhysical, ctx.dpiCoupled, dpi);
        const ay = a.y === undefined ? { value: cur.y, physical: cur.yPhysical } : firstCoord(a.y, ctx.height, ctx.heightPhysical, em, emPhysical, ctx.dpiCoupled, dpi);
        const dy = firstCoord(a.dy, ctx.height, ctx.heightPhysical, em, emPhysical, ctx.dpiCoupled, dpi);
        const x = ax.value + (ctx.unitless ? 0 : dx.value);
        const xPhysical = ax.physical && (ctx.unitless || dx.physical);
        const y = ay.value + dy.value;
        const yPhysical = ay.physical && dy.physical;
        fonts.push(font);
        if (a.x === undefined && a.y === undefined && (ctx.unitless || (a.dx === undefined && a.dy === undefined))) continue;
        const fontFamily = st['font-family'] ?? a['font-family'];
        if (cur.text.trim()) {
          lines.push({ x, y, xPhysical, yPhysical, text: '', fontSize: font.value, fontSizePhysical: font.physical, fontFamily });
        } else {
          cur.x = x;
          cur.y = y;
          cur.xPhysical = xPhysical;
          cur.yPhysical = yPhysical;
          if (font.value !== undefined) {
            cur.fontSize = font.value;
            cur.fontSizePhysical = font.physical;
          }
          if (fontFamily !== undefined) cur.fontFamily = fontFamily;
        }
      } catch (error) {
        if (error !== INVALID_LENGTH) throw error;
        skipped.invalidLengths++;
        skipDepth = 1;
      }
    }
  }
  return lines
    .map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() }))
    .filter((l) => l.text);
}


/** Bounds of the mathematical geometry (not of the fitted arcs, which may stray by the tolerance). */
class Bounds {
  minX = Infinity;
  minY = Infinity;
  maxX = -Infinity;
  maxY = -Infinity;
  add(x: number, y: number): void {
    if (x < this.minX) this.minX = x;
    if (x > this.maxX) this.maxX = x;
    if (y < this.minY) this.minY = y;
    if (y > this.maxY) this.maxY = y;
  }
  merge(o: Bounds): void {
    if (!Number.isFinite(o.minX)) return;
    this.add(o.minX, o.minY);
    this.add(o.maxX, o.maxY);
  }
  /** Cubic (or quadratic, with p2 = p1 control) Bézier: end points and the zeros of the derivative. */
  addCubic(p0: Point2D, p1: Point2D, p2: Point2D, p3: Point2D): void {
    this.add(p3.x, p3.y);
    const roots = (a: number, b: number, c: number, d: number): number[] => {
      // derivative of the cubic polynomial in t: 3(-a + 3b - 3c + d) t² + 6(a - 2b + c) t + 3(b - a)
      const A = -a + 3 * b - 3 * c + d, B = 2 * (a - 2 * b + c), C = b - a;
      if (Math.abs(A) < 1e-15) return Math.abs(B) < 1e-15 ? [] : [-C / B];
      const disc = B * B - 4 * A * C;
      if (disc < 0) return [];
      const sq = Math.sqrt(disc);
      return [(-B + sq) / (2 * A), (-B - sq) / (2 * A)];
    };
    for (const t of [...roots(p0.x, p1.x, p2.x, p3.x), ...roots(p0.y, p1.y, p2.y, p3.y)]) {
      if (t <= 0 || t >= 1) continue;
      const u = 1 - t, w0 = u * u * u, w1 = 3 * u * u * t, w2 = 3 * u * t * t, w3 = t * t * t;
      this.add(w0 * p0.x + w1 * p1.x + w2 * p2.x + w3 * p3.x, w0 * p0.y + w1 * p1.y + w2 * p2.y + w3 * p3.y);
    }
  }
  /** Arc θ1 → θ1 + dθ of C + U cos θ + V sin θ: end point and the axis extremes inside the arc. */
  addEllipseArc(e: ParamEllipse, th1: number, dth: number): void {
    const at = (th: number) => {
      this.add(e.c.x + e.u.x * Math.cos(th) + e.v.x * Math.sin(th), e.c.y + e.u.y * Math.cos(th) + e.v.y * Math.sin(th));
    };
    at(th1 + dth);
    const dir = dth >= 0 ? 1 : -1;
    for (const base of [Math.atan2(e.v.x, e.u.x), Math.atan2(e.v.y, e.u.y)]) {
      for (const th of [base, base + Math.PI]) {
        let rel = ((th - th1) * dir) % (Math.PI * 2);
        if (rel < 0) rel += Math.PI * 2;
        if (rel <= Math.abs(dth)) at(th);
      }
    }
  }
}

const namedPaint: Record<string, string> = {
  black: '#000000', white: '#ffffff', red: '#ff0000', blue: '#0000ff', green: '#008000', lime: '#00ff00',
  yellow: '#ffff00', orange: '#ffa500', silver: '#c0c0c0', gray: '#808080', grey: '#808080', maroon: '#800000',
  navy: '#000080', purple: '#800080', aqua: '#00ffff', cyan: '#00ffff', magenta: '#ff00ff', fuchsia: '#ff00ff',
  teal: '#008080', olive: '#808000',
};
function opacity(value: string | undefined, inherited: number) {
  if (value === undefined) return inherited;
  value = value.trim();
  if (!value) return inherited;
  if (value.toLowerCase() === 'initial') return 1;
  const n = parseOpacity(value);
  if (n === unresolvedOpacity) {
    throw new Error('Cannot determine SVG opacity safely. Replace the expression with a number or percentage before importing.');
  }
  return n ?? inherited;
}

// Split only the three channels. A calculated alpha can contain spaces,
// commas and division signs of its own.
function rgbPaint(value: string) {
  const body = value.slice(value.indexOf('(') + 1, -1).trim();
  const parts = /^([^\s,/]+)\s*,\s*([^\s,/]+)\s*,\s*([^\s,/]+)(?:\s*,\s*([\s\S]+))?$/.exec(body)
    ?? /^([^\s,/]+)\s+([^\s,/]+)\s+([^\s,/]+)(?:\s*\/\s*([\s\S]+))?$/.exec(body);
  if (!parts) return;
  const channels = parts.slice(1, 4).map(v => v.endsWith('%') ? Number(v.slice(0, -1)) * 255 / 100 : Number(v));
  if (!channels.every(Number.isFinite)) return;
  const alpha = parts[4] === undefined ? 1 : opacity(parts[4], NaN);
  if (Number.isFinite(alpha)) return { channels, alpha };
}

function paintColor(raw: string, current: string): string | null {
  if (raw === 'none') return null;
  if (raw.length === 7 && /^#[0-9a-f]{6}$/.test(raw)) return raw;
  const value = raw.trim().toLowerCase() === 'currentcolor' ? current : raw;
  const s = value.trim().toLowerCase();
  if (Object.hasOwn(namedPaint, s)) return namedPaint[s];
  if (/^#[0-9a-f]{8}$/.test(s)) return s.slice(0, 7);
  if (/^#[0-9a-f]{4}$/.test(s)) return paintColor(s.slice(0, 4), current);
  if (/^#[0-9a-f]{3}$/.test(s)) return '#' + s.slice(1).split('').map(v => v + v).join('');
  if (/^rgba?\(/.test(s) && s.endsWith(')')) {
    const rgb = rgbPaint(s);
    if (rgb) return '#' + rgb.channels.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
  }
  return sanitizeColor(s);
}

function paintAlpha(value: string, current: string) {
  if (value.length === 7 && value[0] === '#') return 1;
  value = value.trim();
  if (/^currentcolor$/i.test(value)) value = current.trim();
  if (/^transparent$/i.test(value)) return 0;
  if (/^#[0-9a-f]{8}$/i.test(value)) return parseInt(value.slice(7), 16) / 255;
  if (/^#[0-9a-f]{4}$/i.test(value)) return parseInt(value[4], 16) / 15;
  if (/^rgba?\(/i.test(value) && value.endsWith(')')) return rgbPaint(value)?.alpha ?? 1;
  return 1;
}

interface Paint {
  stroke: string;
  fill: string;
  current: string;
  opacity: number;
  ownOpacity: number;
  fillOpacity: number;
  strokeOpacity: number;
  paintWidth: string;
  rule: 'evenodd' | 'nonzero';
}

function paints(parent: Paint, attrs: SvgNode['attrs'], style: SvgNode['attrs']): Paint {
  const prop = (k: string) => {
    const value = style[k] ?? attrs[k];
    if (value === 'inherit' || value === 'unset' || value === 'revert') return undefined;
    if (value === 'initial') {
      if (k === 'stroke') return 'none';
      if (k === 'fill' || k === 'color') return 'black';
      if (k === 'stroke-width') return '1';
    }
    return value;
  };
  const value = style.opacity ?? attrs.opacity;
  const ownOpacity = value?.toLowerCase() === 'inherit' ? parent.ownOpacity : opacity(value, 1);
  return {
    stroke: prop('stroke') ?? parent.stroke,
    fill: prop('fill') ?? parent.fill,
    current: prop('color') ?? parent.current,
    ownOpacity,
    opacity: parent.opacity * ownOpacity,
    fillOpacity: opacity(prop('fill-opacity'), parent.fillOpacity),
    strokeOpacity: opacity(prop('stroke-opacity'), parent.strokeOpacity),
    paintWidth: prop('stroke-width') ?? parent.paintWidth,
    rule: (prop('fill-rule') ?? parent.rule) === 'evenodd' ? 'evenodd' : 'nonzero',
  };
}

function contour(e: CadEntity, reverse: boolean): Point2D[] {
  let pts: Point2D[];
  switch (e.type) {
    case 'polyline':
      if (!e.vertices.some(v => v.bulge)) return e.vertices;
      if (e.vertices.length > 2000) return [];
      return sampleBulgeLoopForFill(e.vertices);
    case 'circle':
      pts = sampleEllipse({ center: e.center, rx: e.radius, ry: e.radius, rotation: 0 }, 192);
      pts.pop();
      break;
    case 'ellipse':
      pts = sampleEllipse(e, 192);
      if (e.startAngle === undefined) pts.pop();
      break;
    case 'arc': pts = sampleArc(e, undefined, 96); break;
    case 'line': return [e.p1, e.p2];
    default: return [];
  }
  return reverse ? pts.reverse() : pts;
}

const hidesOverflow = (attrs: SvgNode['attrs'], style: SvgNode['attrs']) =>
  (style.overflow ?? attrs.overflow)?.trim().toLowerCase() === 'hidden';

interface ClipTarget {
  regions: Point2D[][][];
  loopCount: number;
}

// Each child has already applied its own clip rule. Flattening the regions here
// would make the even-odd stroke and hatch clippers cancel overlapping siblings.
function unionClipRegions(regions: Point2D[][][]): Point2D[][] | null {
  // Merge pairs so a long list of separate shapes doesn't repeatedly rebuild
  // the entire prefix. Keep the vertex budget on intermediate results too.
  while (regions.length) {
    let vertices = 0;
    for (const region of regions) {
      for (const loop of region) vertices += loop.length;
    }
    if (vertices > 2000) return null;
    if (regions.length === 1) return regions[0];
    const next: Point2D[][][] = [];
    for (let i = 0; i < regions.length; i += 2) {
      const other = regions[i + 1];
      next.push(other ? booleanLoops2D(regions[i], other, 'union') : regions[i]);
    }
    regions = next;
  }
  return [];
}

function visibilityHidden(value: string | undefined, inherited: boolean): boolean {
  switch (visibilityValue(value ?? '')) {
    case 'visible':
    case 'initial': return false;
    case 'hidden':
    case 'collapse': return true;
    default: return inherited;
  }
}

interface WalkCtx extends Paint {
  /** Geometry-only pass for a group's fill-box, in its local SVG coordinates. */
  measure?: Bounds;
  inSwitch?: boolean;
  hidden: boolean;
  /** Intersection of explicit hidden SVG viewports in final CAD coordinates. */
  viewport?: Point2D[];
  clip?: Point2D[][];
  clipTarget?: ClipTarget;
  /** Keep the placement conventions of older unitless drawings. */
  unitless: boolean;
  /** True when 1 user unit scales with 25.4 / dpi (not fixed by a physical viewBox). */
  dpiCoupled: boolean;
  /** True when an ancestor transform or offset in a dpi-coupled space introduced a dpi-dependent translation. */
  hasDpiTransform: boolean;
  matrix: Matrix2D;
  layer: string;
  color: string;
  width: number;
  height: number;
  widthPhysical: boolean;
  heightPhysical: boolean;
  fontSize?: number;
  fontSizePhysical: boolean;
  strokeWidth?: number;
  strokeWidthPhysical: boolean;
  fontFamily?: string;
  textAnchor?: string;
  /** Inside an expanded <use>: no layers are created from ids there. */
  inUse: boolean;
  useDepth: number;
  useChain: SvgNode[];
}

function diagonal(ctx: WalkCtx): number {
  return Math.hypot(ctx.width, ctx.height) / Math.SQRT2;
}

function cssTransform(node: SvgNode, base: Record<string, string>, rules: SvgStyleRules, ctx: WalkCtx, dpi: number) {
  const { attrs } = node;
  let fontResolved = false;
  const resolveFont = (value: string) => {
    if (fontResolved || !/(?:em|ex)\b/i.test(value)) return;
    // Transform declarations can precede the winning font-size in the sheet.
    const fontSize = rules.resolve(node, base)['font-size'] ?? attrs['font-size'];
    fontResolved = true;
    if (!fontSize) return;
    const font = computedFontSize(fontSize, ctx.fontSize, ctx.fontSizePhysical, ctx.dpiCoupled, dpi);
    ctx = { ...ctx, fontSize: font.value, fontSizePhysical: font.physical };
  };
  let origin: Point2D | undefined;
  let matrix: Matrix2D | undefined;
  // Only a valid higher-priority declaration replaces the previous winner.
  // Resolve the two properties separately before composing the local matrix once.
  const style = rules.resolve(node, base, (property, value) => {
    resolveFont(value);
    if (property === 'transform-origin') {
      const point = groupOrigin(value, ctx, dpi);
      if (!point) return false;
      origin = point;
    } else {
      const parsed = cssGroupMatrix(value, ctx, dpi);
      if (!parsed) return false;
      matrix = parsed;
    }
    return true;
  });
  if (!origin && attrs['transform-origin']) {
    resolveFont(attrs['transform-origin']);
    origin = groupOrigin(attrs['transform-origin'], ctx, dpi, true);
  }
  return { style, matrix, origin };
}

// Unlike SVG presentation attributes, CSS uses typed arguments. Reject the
// entire declaration on a bad function instead of applying a partial matrix.
function cssGroupMatrix(value: string, ctx: WalkCtx, dpi: number): Matrix2D | undefined {
  if (/^(none|initial|unset)$/i.test(value)) return matIdentity();
  const fn = /\s*([a-z]+)\(([^()]{1,200})\)/iy;
  const number = /^[+-]?(?:\d+|\d*\.\d+)(?:e[+-]?\d+)?$/i;
  const factor = (s: string) => s.endsWith('%') ? Number(s.slice(0, -1)) / 100 : Number(s);
  const length = (s: string, x: boolean) => {
    if (number.test(s)) return Number(s) === 0 ? 0 : NaN;
    if (!/(?:%|px|mm|cm|in|pt|pc|em|ex)$/i.test(s) || /\s/.test(s)) return NaN;
    return resolveLength(s, x ? ctx.width : ctx.height, x ? ctx.widthPhysical : ctx.heightPhysical,
      ctx.fontSize ?? INITIAL_EM, ctx.fontSizePhysical, ctx.dpiCoupled, dpi).value;
  };
  let matrix = matIdentity();
  for (let count = 0; fn.lastIndex < value.length; count++) {
    const match = fn.exec(value);
    if (!match || count >= 64) return;
    const name = match[1].toLowerCase();
    const args = match[2].split(',').map(s => s.trim());
    const [x, y] = args;
    let m: Matrix2D;
    if (name === 'matrix' && args.length === 6 && args.every(s => number.test(s))) {
      const [a, b, c, d, e, f] = args.map(Number);
      m = { a, b, c, d, e, f };
    } else if (/^scale[xy]?$/.test(name) && args.length <= (name === 'scale' ? 2 : 1)) {
      if (!args.every(s => number.test(s.replace(/%$/, '')))) return;
      m = matScale(name === 'scaley' ? 1 : factor(x), name === 'scalex' ? 1 : factor(y ?? x));
    } else if (/^translate[xy]?$/.test(name) && args.length <= (name === 'translate' ? 2 : 1)) {
      try {
        m = name === 'translatey' ? matTranslate(0, length(x, false)) : matTranslate(length(x, true), length(y ?? '0', false));
      } catch (error) {
        if (error === INVALID_LENGTH) return;
        throw error;
      }
    } else if (/^(rotate|skewx|skewy)$/.test(name) && args.length === 1) {
      const unit = /(deg|grad|rad|turn)$/i.exec(x)?.[1].toLowerCase();
      const raw = unit ? x.slice(0, -unit.length) : x;
      if (!number.test(raw) || (!unit && Number(raw) !== 0)) return;
      const degrees = Number(raw) * (unit === 'turn' ? 360 : unit === 'rad' ? 180 / Math.PI : unit === 'grad' ? 0.9 : 1);
      if (name === 'rotate') m = matRotate(degrees);
      else {
        const slope = Math.tan(degrees * Math.PI / 180);
        m = { a: 1, b: name === 'skewy' ? slope : 0, c: name === 'skewx' ? slope : 0, d: 1, e: 0, f: 0 };
      }
    } else return;
    matrix = matMultiply(matrix, m);
    if (!Object.values(matrix).every(Number.isFinite)) return;
  }
  return matrix;
}

// SVG groups use the current viewport as their default transform reference box.
// A single coordinate centres the other axis. Only presentation attributes
// accept non-zero unitless lengths.
function groupOrigin(value: string, ctx: WalkCtx, dpi: number, attribute = false): Point2D | undefined {
  const parts = value.trim().toLowerCase().split(/\s+/, 4);
  if (parts.length > 3) return;
  const length = (s: string, horizontal: boolean) => {
    const token = /^([+-]?(?:\d+|\d*\.\d+)(?:e[+-]?\d+)?)(%|mm|cm|in|pt|pc|px|em|ex)?$/.exec(s);
    if (!token || (!attribute && !token[2] && Number(token[1]) !== 0)) throw INVALID_LENGTH;
    return resolveLength(s, horizontal ? ctx.width : ctx.height, horizontal ? ctx.widthPhysical : ctx.heightPhysical,
      ctx.fontSize ?? INITIAL_EM, ctx.fontSizePhysical, ctx.dpiCoupled, dpi).value;
  };
  const z = parts[2];
  let [x, y = 'center'] = parts;
  if (parts.length === 1 && (x === 'initial' || x === 'unset')) x = 'center';
  if (x === 'top' || x === 'bottom' || y === 'left' || y === 'right') {
    if (!/^(top|bottom|center)$/.test(x) || !/^(left|right|center)$/.test(y)) return;
    [x, y] = [y, x];
  }
  try {
    // The third coordinate has no effect on a 2D matrix, but must be a length.
    if (z !== undefined && (z.endsWith('%') || !Number.isFinite(length(z, true)))) return;
    const horizontal = x === 'left' ? '0' : x === 'center' ? '50%' : x === 'right' ? '100%' : x;
    const vertical = y === 'top' ? '0' : y === 'center' ? '50%' : y === 'bottom' ? '100%' : y;
    return pt(length(horizontal, true), length(vertical, false));
  } catch (error) {
    if (error !== INVALID_LENGTH) throw error;
    return;
  }
}

function resolveGroupTransform(node: SvgNode, base: Record<string, string>, rules: SvgStyleRules, ctx: WalkCtx, dpi: number) {
  const { attrs } = node;
  let { style, matrix, origin } = cssTransform(node, base, rules, ctx, dpi);
  if (!matrix && attrs.transform) matrix = parseSvgTransform(attrs.transform);
  return { style, matrix, origin };
}

function groupStyle(
  node: SvgNode, base: Record<string, string>, rules: SvgStyleRules, ctx: WalkCtx, dpi: number,
  measure: (node: SvgNode, parent: WalkCtx, style: Record<string, string>) => Bounds,
) {
  const { style, matrix, origin } = resolveGroupTransform(node, base, rules, ctx, dpi);
  if (style['transform-box']?.toLowerCase() === 'fill-box' && !rules.hidden(node, style)) {
    // Translation by fixed lengths is independent of the pivot. Percentages
    // can require a box even if the sheet itself has no known dimensions.
    const usesPivot = matrix && (matrix.a !== 1 || matrix.d !== 1 || matrix.b !== 0 || matrix.c !== 0);
    if (usesPivot || style.transform?.includes('%') || !Number.isFinite(ctx.width) || !Number.isFinite(ctx.height)) {
      const box = measure(node, ctx, style);
      // A zero width or height is valid, including for a single straight line.
      if (Number.isFinite(box.minX)) {
        const ref = { ...ctx, width: box.maxX - box.minX, height: box.maxY - box.minY };
        const local = resolveGroupTransform(node, base, rules, ref, dpi);
        const pivot = pt(box.minX + (local.origin?.x ?? 0), box.minY + (local.origin?.y ?? 0));
        return { style, matrix: aroundOrigin(local.matrix, pivot) };
      }
    }
  }
  return { style, matrix: aroundOrigin(matrix, origin) };
}

function aroundOrigin(matrix?: Matrix2D, origin?: Point2D): Matrix2D | undefined {
  if (!matrix || !origin || (!origin.x && !origin.y)) return matrix;
  // Apply the pivot once to the complete local list, before the parent matrix.
  const { x, y } = origin;
  const e = matrix.e + (1 - matrix.a) * x - matrix.c * y;
  const f = matrix.f + (1 - matrix.d) * y - matrix.b * x;
  return Number.isFinite(e) && Number.isFinite(f) ? { ...matrix, e, f } : matrix;
}

function resolveStrokeWidth(raw: string | undefined, ctx: WalkCtx, dpi: number): { value: number | undefined; physical: boolean } {
  if (raw === undefined || raw === 'inherit') return { value: ctx.strokeWidth, physical: ctx.strokeWidthPhysical };
  // Preserve the existing by-layer lineweight for plain unitless drawings.
  if (raw.trim() && Number.isFinite(Number(raw))) return { value: undefined, physical: true };
  const em = ctx.fontSize ?? INITIAL_EM;
  const emPhysical = ctx.fontSize !== undefined ? ctx.fontSizePhysical : !ctx.dpiCoupled;
  const r = resolveLength(raw, diagonal(ctx), ctx.widthPhysical && ctx.heightPhysical, em, emPhysical, ctx.dpiCoupled, dpi);
  return { value: r.value, physical: r.physical };
}

export function importSvgToCadDocument(
  svgText: string,
  name = 'SVG Import',
  options: SvgImportOptions = {},
): SvgImportResult {
  const languageMatches = options.languageMatches ?? svgLanguageMatches(svgText);
  if (languageMatches) options = { ...options, languageMatches };
  if (options.widthMm !== undefined && options.widthMm > 0 && options.scale === undefined) {
    const { widthMm, ...rest } = options;
    const first = importSvgCore(svgText, name, rest);
    if (first.sizeMm.width > 1e-12) {
      return importSvgCore(svgText, name, { ...rest, scaleFactor: (rest.scaleFactor ?? 1) * (widthMm / first.sizeMm.width) });
    }
    return first;
  }
  return importSvgCore(svgText, name, options);
}

function importSvgCore(svgText: string, name: string, options: SvgImportOptions): SvgImportResult {
  try {
    return readSvg(svgText, name, options);
  } catch (error) {
    if (error !== UNRESOLVED_DISPLAY && !(error instanceof SvgLimitError)) throw error;
    return {
      doc: createBlankDocument(name, options.targetUnits ?? 'mm'), entityCount: 0, layersCreated: [],
      ...(error instanceof SvgLimitError ? { limit: error.limit, warnings: [error.message] } : { warnings: [DISPLAY_WARNING] }),
      sizeMm: { width: 0, height: 0 }, physical: false, dpi: options.dpi ?? 96, skipped: emptySkipped(), fillCount: 0, textCount: 0,
    };
  }
}

function readSvg(svgText: string, name: string, options: SvgImportOptions): SvgImportResult {
  const warnings: string[] = [];
  const skipped = emptySkipped();
  const dpi = options.dpi && options.dpi > 0 ? options.dpi : 96;
  const targetUnits: CadUnit = options.targetUnits ?? 'mm';
  if (svgText.length > MAX_SVG_LENGTH) {
    warnings.push('SVG input exceeds 10 MB safety cap; import aborted.');
    return {
      doc: createBlankDocument(name, targetUnits), entityCount: 0, layersCreated: [], warnings,
      sizeMm: { width: 0, height: 0 }, physical: false, dpi, skipped, fillCount: 0, textCount: 0,
    };
  }

  const defaultLayer = options.defaultLayer ?? 'SVG_IMPORT';
  const maxEntities = Math.max(100, options.maxEntities ?? 100_000);
  const k = options.scaleFactor && options.scaleFactor > 0 && Number.isFinite(options.scaleFactor) ? options.scaleFactor : 1;

  const doc = createBlankDocument(name, targetUnits);
  const layerNames = new Set<string>(doc.layers.map((l) => l.name));
  const layersCreated: string[] = [];
  const ensureLayer = (layerName: string): string => {
    const clean = layerName.replace(/[^\p{L}\p{N}_\-. ]+/gu, '_').trim() || defaultLayer;
    if (!layerNames.has(clean)) {
      layerNames.add(clean);
      layersCreated.push(clean);
      const newLayer: Layer = {
        name: clean,
        color: '#e6edf3',
        linetype: 'CONTINUOUS',
        lineweight: 0.25,
        visible: true,
        frozen: false,
        locked: false,
        printable: true,
      };
      doc.layers.push(newLayer);
    }
    return clean;
  };

  const { root, ids, unitless, styleRules } = parseSvgTree(svgText, skipped);
  const svgNode = findRootSvg(root);
  const svgAttrs = svgNode?.attrs ?? null;
  const emptyStyle = parseInlineStyle(undefined);
  const resolvedStyle = (node: SvgNode) =>
    styleRules.resolve(node, node.attrs.style ? parseInlineStyle(node.attrs.style) : emptyStyle);
  const rootStyle = svgNode ? resolvedStyle(svgNode) : emptyStyle;
  const vp = svgViewport(svgAttrs, dpi, options.scale !== undefined, rootStyle);
  // Desk2D's own SVG keeps the drawing's coordinates (x, −y) so it comes back where it was drawn.
  const ownSvg = Boolean(svgAttrs && svgAttrs['data-desk2d-units'] !== undefined);
  let usedDpi = false;
  const noteDpi = (isPhysical: boolean) => { if (!isPhysical) usedDpi = true; };

  const pageRect = ownSvg ? svgNode?.children.find(ch => ch.tag === 'rect') : undefined;
  const mmToDoc = 1 / UNIT_TO_MM[targetUnits];
  const scaleX = (options.scale ?? vp.userToMmX) * mmToDoc;
  const scaleY = (options.scale ?? vp.userToMmY) * mmToDoc;
  const cadOffsetX = options.scale !== undefined ? 0 : vp.offsetMmX * mmToDoc;
  const cadOffsetY = options.scale !== undefined ? 0 : vp.offsetMmY * mmToDoc;
  const cadVpH = options.scale !== undefined ? vp.vbH * scaleY : vp.viewportHeightMm * mmToDoc;
  const tol = Math.max(1e-9, (options.toleranceMm ?? 0.005) * mmToDoc);
  const eps = tol * 1e-3;

  const toCad = (p: Point2D, m: Matrix2D): Point2D => {
    const tp = matApply(m, p);
    if (ownSvg) return pt(tp.x * scaleX * k, -tp.y * scaleY * k);
    const sx = (tp.x - vp.vbMinX) * scaleX + cadOffsetX;
    // Flip Y cleanly around viewport (preserving aspect-ratio alignment offset in CAD Y-up)
    const sy = cadVpH > 0 ? cadVpH - ((tp.y - vp.vbMinY) * scaleY + cadOffsetY) : -tp.y * scaleY;
    return pt(sx * k, sy * k);
  };

  let totalVertices = 0;
  const maxTotalVertices = 250_000;
  let vertexTruncated = false;
  let stopped = false;
  let visits = 0;
  let textCount = 0;
  const checkEntityBudget = () => {
    if (doc.entities.length >= maxEntities) throw new SvgLimitError({ kind: 'objects', max: maxEntities });
  };
  const reserveBudget = (vertCost: number): boolean => {
    checkEntityBudget();
    if (totalVertices + vertCost > maxTotalVertices) {
      vertexTruncated = true;
      stopped = true;
      return false;
    }
    totalVertices += vertCost;
    return true;
  };

  const plainNumber = (v: string) => /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(v) && Number.isFinite(Number(v));
  const drawing = new Bounds();
  let bounds = drawing;
  let fillCount = 0;
  let fillVertices = 0;
  const reversed = new WeakSet<CadEntity>();
  type Props = Omit<Extract<CadEntity, { type: 'line' }>, 'type' | 'p1' | 'p2'>;
  let output = doc.entities;
  const push = (e: CadEntity) => output === doc.entities ? commit(e) : output.push(e);

  /** A closed or open contour from exact segments in user space → circle, ellipse, arc, line or bulged polyline. */
  const emitSubpath = (sp: SourceContour, m: Matrix2D, props: Props, measure?: Bounds): void => {
    const c = (x: number, y: number) => measure ? matApply(m, pt(x, y)) : toCad(pt(x, y), m);
    const verts: PolylineVertex[] = [c(sp.x0, sp.y0)];
    const local = new Bounds();
    local.add(verts[0].x, verts[0].y);
    const arcs: Array<{ e: ParamEllipse; th1: number; dth: number }> = [];
    let onlyArcs = true;
    let cx = sp.x0, cy = sp.y0;
    for (const s of sp.segs) {
      const p0 = c(cx, cy);
      if (s.k === 'L') {
        onlyArcs = false;
        const p = c(s.x, s.y);
        local.add(p.x, p.y);
        if (!measure) pushBulgeVertex(verts, p, 0, eps);
      } else if (s.k === 'C') {
        onlyArcs = false;
        const a1 = c(s.x1, s.y1), a2 = c(s.x2, s.y2), a3 = c(s.x, s.y);
        local.addCubic(p0, a1, a2, a3);
        if (!measure) fitCurveToBulges(verts, (t, o) => {
          const u = 1 - t, w0 = u * u * u, w1 = 3 * u * u * t, w2 = 3 * u * t * t, w3 = t * t * t;
          o.x = w0 * p0.x + w1 * a1.x + w2 * a2.x + w3 * a3.x;
          o.y = w0 * p0.y + w1 * a1.y + w2 * a2.y + w3 * a3.y;
          return o;
        }, 0, 1, p0, a3, tol, eps);
      } else if (s.k === 'Q') {
        onlyArcs = false;
        const a1 = c(s.x1, s.y1), a2 = c(s.x, s.y);
        local.addCubic(p0, { x: p0.x + (2 / 3) * (a1.x - p0.x), y: p0.y + (2 / 3) * (a1.y - p0.y) },
          { x: a2.x + (2 / 3) * (a1.x - a2.x), y: a2.y + (2 / 3) * (a1.y - a2.y) }, a2);
        if (!measure) fitCurveToBulges(verts, (t, o) => {
          const u = 1 - t, w0 = u * u, w1 = 2 * u * t, w2 = t * t;
          o.x = w0 * p0.x + w1 * a1.x + w2 * a2.x;
          o.y = w0 * p0.y + w1 * a1.y + w2 * a2.y;
          return o;
        }, 0, 1, p0, a2, tol, eps);
      } else {
        const end = c(s.x, s.y);
        const ac = Math.abs(cx - s.x) < 1e-12 && Math.abs(cy - s.y) < 1e-12 ? null : arcCenter(cx, cy, s);
        if (!ac) {
          // Zero radius is a straight line (SVG 2 B.2.5); the same end point draws nothing.
          if (Math.abs(cx - s.x) >= 1e-12 || Math.abs(cy - s.y) >= 1e-12) {
            onlyArcs = false;
            local.add(end.x, end.y);
            if (!measure) pushBulgeVertex(verts, end, 0, eps);
          }
        } else {
          const cc = c(ac.cx, ac.cy);
          const ue = c(ac.cx + ac.rx * ac.cosPhi, ac.cy + ac.rx * ac.sinPhi);
          const ve = c(ac.cx - ac.ry * ac.sinPhi, ac.cy + ac.ry * ac.cosPhi);
          const e = paramEllipse(cc, { x: ue.x - cc.x, y: ue.y - cc.y }, { x: ve.x - cc.x, y: ve.y - cc.y });
          local.addEllipseArc(e, ac.th1, ac.dth);
          if (!measure) {
            appendEllipseArc(verts, e, ac.th1, ac.dth, end, tol, eps);
            arcs.push({ e, th1: ac.th1, dth: ac.dth });
          }
        }
      }
      cx = s.x;
      cy = s.y;
    }
    if (measure) {
      if (sp.segs.length) measure.merge(local);
      return;
    }
    const pushHere = (e: CadEntity) => {
      if (onlyArcs && arcs.length && arcs[0].dth * arcs[0].e.orient < 0) reversed.add(e);
      bounds.merge(local);
      push(e);
    };
    let closed = sp.closed;
    const first = verts[0];
    const last = verts[verts.length - 1];
    const meets = verts.length > 2 && Math.abs(first.x - last.x) <= eps && Math.abs(first.y - last.y) <= eps;
    // A path that ends on its start point is one closed contour (for laser and nesting), with or without Z.
    if (meets) {
      verts.pop();
      closed = true;
    }

    // Whole circle or ellipse drawn as arcs of one curve; one open arc.
    if (onlyArcs && arcs.length > 0) {
      const e0 = arcs[0].e;
      const sameCurve = arcs.every(({ e }) =>
        Math.hypot(e.c.x - e0.c.x, e.c.y - e0.c.y) <= tol && Math.abs(e.rx - e0.rx) <= tol && Math.abs(e.ry - e0.ry) <= tol &&
        e.circle === e0.circle &&
        (e0.circle || Math.abs(Math.sin(e.rotation - e0.rotation)) <= 1e-7) && e.orient === e0.orient);
      const total = arcs.reduce((acc, a) => acc + a.dth, 0);
      if (closed && sameCurve && Math.abs(Math.abs(total) - Math.PI * 2) <= 1e-6 && arcs.every((a) => Math.sign(a.dth) === Math.sign(total))) {
        if (!reserveBudget(1)) return;
        if (e0.circle) pushHere({ ...props, id: createId(), type: 'circle', center: e0.c, radius: e0.rx });
        else pushHere({ ...props, id: createId(), type: 'ellipse', center: e0.c, rx: e0.rx, ry: e0.ry, rotation: e0.rotation });
        return;
      }
      if (!closed && arcs.length === 1 && sp.segs.length === 1) {
        const { e, th1, dth } = arcs[0];
        if (!reserveBudget(1)) return;
        if (e.circle) {
          const p0 = verts[0], p1 = verts[verts.length - 1];
          const a0 = Math.atan2(p0.y - e.c.y, p0.x - e.c.x), a1 = Math.atan2(p1.y - e.c.y, p1.x - e.c.x);
          const ccw = e.orient * dth > 0;
          pushHere({ ...props, id: createId(), type: 'arc', center: e.c, radius: e.rx, startAngle: ccw ? a0 : a1, endAngle: ccw ? a1 : a0 });
        } else {
          const { start, end } = ellipseEntityAngles(e, th1, dth);
          pushHere({ ...props, id: createId(), type: 'ellipse', center: e.c, rx: e.rx, ry: e.ry, rotation: e.rotation, startAngle: start, endAngle: end });
        }
        return;
      }
    }

    if (verts.length < 2) return;
    const remaining = maxTotalVertices - totalVertices;
    if (verts.length > remaining) {
      vertexTruncated = true;
      stopped = true;
      if (remaining >= 2 && doc.entities.length < maxEntities) {
        const kept = verts.slice(0, remaining);
        delete kept[kept.length - 1].bulge;
        totalVertices += kept.length;
        // Never invent a fake closing chord on a truncated contour: it stays open.
        pushHere({ ...props, id: createId(), type: 'polyline', vertices: kept, closed: false });
      }
      return;
    }
    if (!reserveBudget(verts.length)) return;
    if (verts.length === 2 && !closed && !verts[0].bulge) {
      pushHere({ ...props, id: createId(), type: 'line', p1: pt(verts[0].x, verts[0].y), p2: pt(verts[1].x, verts[1].y) });
    } else {
      pushHere({ ...props, id: createId(), type: 'polyline', vertices: verts, closed });
    }
  };

  const commit = (e: CadEntity) => {
    checkEntityBudget();
    if (e.layer === defaultLayer && !layerNames.has(defaultLayer)) e.layer = ensureLayer(defaultLayer);
    doc.entities.push(e);
  };

  // Use the CAD polygon clipper for viewport edges. It includes coincident
  // strokes and preserves native lines, circles and arcs.
  const clipStroke = (e: CadEntity, viewport: Point2D[]) => {
    if (stopped) return;
    for (const part of clipEntitiesToPolygon([e], viewport)) {
      commit(part);
      if (stopped) break;
      const box = entityBBox(part, doc);
      drawing.add(box.minX, box.minY);
      drawing.add(box.maxX, box.maxY);
    }
  };

  // Collect a complete compound path before painting it. The holes belong to
  // this one paint operation, never to the next element on the same layer.
  const paintShape = (ctx: WalkCtx, shapes: CadEntity[], box: Bounds, props: Props) => {
    const fill = options.outlinesOnly ? 'none' : ctx.fill;
    const color = paintColor(fill, ctx.current);
    const alpha = ctx.opacity * ctx.fillOpacity * paintAlpha(fill, ctx.current);
    const stroke = paintColor(ctx.stroke, ctx.current);
    const drawStroke = options.outlinesOnly ||
      (stroke && ctx.strokeOpacity * paintAlpha(ctx.stroke, ctx.current) > 0 && parseFloat(ctx.paintWidth) !== 0);
    const clip = ctx.clip;
    const viewport = ctx.viewport;
    const strokeShape = viewport ? (e: CadEntity) => clipStroke(e, viewport) : commit;
    const raw: Point2D[][] = [];
    let points = 0;
    for (const e of shapes) {
      const loop = contour(e, reversed.has(e));
      points += loop.length;
      if (!loop.length || points > 2000 || raw.length >= 256) {
        skipped.fills++;
        if (drawStroke && !clip && !ctx.clipTarget) {
          shapes.forEach(strokeShape);
          if (!viewport) drawing.merge(box);
        }
        return;
      }
      raw.push(loop);
    }
    const extend = (pts: Point2D[]) => { for (const p of pts) drawing.add(p.x, p.y); };
    if (ctx.clipTarget) {
      const loops = paintedLoops(raw, ctx.rule, clip);
      if (!loops) skipped.clipPaths++;
      else if (loops.length) {
        ctx.clipTarget.loopCount += loops.length;
        if (ctx.clipTarget.loopCount <= 256) ctx.clipTarget.regions.push(loops);
      }
      return;
    }
    if (isUrl(fill) && alpha > 0) skipped.gradients++;
    else if (!isNone(fill) && alpha > 0) {
      let loops = color && !stopped && !vertexTruncated ? paintedLoops(raw, ctx.rule, clip) : null;
      if (loops?.length && viewport) loops = booleanLoops2D(loops, [viewport], 'intersect');
      if (!loops || !color) skipped.fills++;
      else if (loops.length) {
        for (const loop of loops) fillVertices += loop.length;
        if (fillVertices > maxTotalVertices * 8) {
          vertexTruncated = stopped = true;
          skipped.fills++;
          return;
        }
        commit({ ...props, transparency: undefined, id: drawStroke ? createId() : shapes[0].id, ...solid(loops, color, alpha), ...(drawStroke ? { importedWithStroke: true } : {}) });
        fillCount++;
        if (clip || viewport) loops.forEach(extend);
        else drawing.merge(box);
      }
    } else if (alpha === 0 && !isNone(fill)) skipped.fills++;
    if (drawStroke) {
      if (!clip && !viewport) drawing.merge(box);
      for (let i = 0; i < shapes.length; i++) {
        const e = shapes[i];
        if (!clip) { strokeShape(e); continue; }
        const closed = e.type === 'circle' || (e.type === 'ellipse' && e.startAngle === undefined) || (e.type === 'polyline' && e.closed);
        const pts = raw[i];
        if (!pts.length) continue;
        for (const chain of clipOpenPolylineToLoops(closed ? [...pts, pts[0]] : pts, clip)) {
          if (!viewport) extend(chain);
          strokeShape({ ...props, id: createId(), type: 'polyline', vertices: chain, closed: false });
        }
      }
    }
  };

  const warnUnresolved = (inSwitch: boolean) => {
    const msg = inSwitch
      ? 'SVG <switch> content could not be resolved and was skipped. Check the source before cutting.'
      : 'SVG language could not be resolved. Affected content was skipped. Check the source before cutting.';
    if (!warnings.includes(msg)) warnings.push(msg);
  };

  const condition = (node: SvgNode, inSwitch: boolean) => {
    if (node.condition === undefined) node.condition = svgCondition(node.attrs, options.languageMatches);
    if (node.condition === null) warnUnresolved(inSwitch);
    else if (node.attrs.systemLanguage && !options.languageMatches) {
      const msg = `SVG ${inSwitch ? '<switch>' : 'systemLanguage'} used the runtime language without a renderer. Verify the selected geometry before cutting.`;
      if (!warnings.includes(msg)) warnings.push(msg);
    }
    return node.condition;
  };

  // A malformed coordinate must never turn into a plausible point at the origin.
  // Stop just this element (including dependent children), leaving siblings importable.
  const walk = (node: SvgNode, ctx: WalkCtx): void => {
    // Root and referenced viewports can enter here without visiting the
    // container. No child can override a fully transparent composite.
    if (!ctx.measure && !ctx.opacity) return;
    for (let i = 0; i < node.children.length; i++) {
      if (stopped) return;
      try {
        visitNode(node.children[i], ctx, undefined, node.children[i + 1]);
      } catch (error) {
        if (error !== INVALID_LENGTH) throw error;
        if (!ctx.measure) skipped.invalidLengths++;
      }
    }
  };

  // Track only the active reference path. Siblings can reuse the same clip
  // definition in different coordinate systems.
  const activeClips = new Set<SvgNode>();
  const applyClip = (ctx: WalkCtx, clip: string | undefined): boolean => {
    if (!clip || isNone(clip)) return true;
    // Only CSS whitespace may precede the local fragment. Quotes must match.
    const ref = /^url\([ \t\r\n\f]*(["']?)#([^\s"'()]+)\1[ \t\r\n\f]*\)$/i.exec(clip.trim());
    const target = ref && ids.get(ref[2]);
    if (!target || target.tag !== 'clippath' || target.attrs.clipPathUnits === 'objectBoundingBox') {
      skipped.clipPaths++;
      return !ctx.clipTarget;
    }
    if (activeClips.has(target) || activeClips.size >= MAX_CLIP_DEPTH) {
      skipped.clipPaths++;
      return false;
    }
    const clipTarget: ClipTarget = { regions: [], loopCount: 0 };
    // Build the definition in the referencing element's space. Apply its
    // consumer's inherited clip once, after uniting the clipped children.
    const definition: WalkCtx = {
      ...ctx, hidden: false, clip: undefined, clipTarget,
      matrix: matMultiply(ctx.matrix, parseSvgTransform(target.attrs.transform)),
      rule: target.attrs['clip-rule'] === 'evenodd' ? 'evenodd' : 'nonzero',
    };
    activeClips.add(target);
    try {
      if (!applyClip(definition, resolvedStyle(target)['clip-path'] ?? target.attrs['clip-path'])) return false;
      walk(target, definition);
    } finally {
      activeClips.delete(target);
    }
    const loops = clipTarget.loopCount <= 256 ? unionClipRegions(clipTarget.regions) : null;
    if (!loops) { skipped.clipPaths++; return false; }
    if (!loops.length || stopped) return false;
    ctx.clip = ctx.clip ? booleanLoops2D(ctx.clip, loops, 'intersect') : loops;
    return ctx.clip.length > 0;
  };

  // Nested fill-box groups are measured inside out. Reuse a result on the
  // drawing pass only in the same viewport, font and reference chain.
  const boxes = new WeakMap<SvgNode, { parent: WalkCtx; box: Bounds }>();
  let measured = 0;
  // Bound repeated work from nested references to the same long path.
  // Measuring must not consume the drawing's own vertex or entity budget.
  let measureBudget = MAX_SVG_LENGTH;
  // Charge the source scan on a miss, and command work on every replay.
  // Keep the two passes independent even when they share the same parse.
  let cssPathBudget = MAX_SVG_LENGTH;
  const cssPaths = new Map<string, ParsedPath>();
  let cachedCommands = 0;
  const cssPath = (data: string, measuring: boolean): ParsedPath => {
    const cached = cssPaths.get(data);
    const cost = cached?.commands ?? data.length;
    if (measuring) measureBudget -= cost;
    else cssPathBudget -= cost;
    if (measureBudget < 0 || cssPathBudget < 0) {
      throw new SvgLimitError({ kind: 'path work', max: MAX_SVG_LENGTH });
    }
    if (cached) return cached;
    const parsed = parseSvgPathSegments(data);
    if (parsed.truncated) throw new SvgLimitError({ kind: 'path commands', max: MAX_PATH_COMMANDS });
    // Retain at most one full path's worth of commands across all keys.
    // Eviction only forces another charged scan, never a partial contour.
    if (cachedCommands + parsed.commands > MAX_PATH_COMMANDS) {
      cssPaths.clear();
      cachedCommands = 0;
    }
    cachedCommands += parsed.commands;
    cssPaths.set(data, parsed);
    return parsed;
  };
  const measureGroup = (node: SvgNode, parent: WalkCtx, style: Record<string, string>) => {
    const cached = boxes.get(node);
    const prev = cached?.parent;
    if (cached && prev && prev.useChain === parent.useChain && Object.is(prev.width, parent.width) &&
        Object.is(prev.height, parent.height) && prev.dpiCoupled === parent.dpiCoupled && prev.fontSize === parent.fontSize) {
      return cached.box;
    }
    const box = new Bounds();
    const font = computedFontSize(style['font-size'] ?? node.attrs['font-size'], parent.fontSize,
      parent.fontSizePhysical, parent.dpiCoupled, dpi);
    walk(node, { ...parent, measure: box, matrix: matIdentity(), fontSize: font.value, fontSizePhysical: font.physical });
    boxes.set(node, { parent, box });
    return box;
  };

  const visitNode = (
    node: SvgNode,
    parent: WalkCtx,
    viewportOverride?: { w?: ResolvedLength; h?: ResolvedLength },
    next?: SvgNode,
  ): void => {
    if (stopped) return;
    if (parent.measure) {
      if (++measured > MAX_MEASURED_ELEMENTS) throw UNRESOLVED_DISPLAY;
      measureBudget -= node.attrs.points?.length ?? 0;
      if (measureBudget < 0) throw UNRESOLVED_DISPLAY;
    } else if (++visits > MAX_ELEMENT_VISITS) {
      throw new SvgLimitError({ kind: 'elements', max: MAX_ELEMENT_VISITS });
    }
    const { tag, attrs } = node;
    if (NOT_DRAWN_TAGS.has(tag)) return;
    const inSwitch = tag === 'switch' || !!parent.inSwitch;
    // Outside a switch the condition gates only this subtree, never its siblings.
    if ((inSwitch || attrs.systemLanguage !== undefined) && !condition(node, inSwitch)) return;
    if (tag === 'foreignobject' && !parent.measure) {
      skipped.foreignObjects++;
      return;
    }
    const group = tag === 'g' && (styleRules.hasTransforms || attrs['transform-origin'] || attrs.style)
      ? groupStyle(node, attrs.style ? parseInlineStyle(attrs.style) : emptyStyle, styleRules, parent, dpi, measureGroup)
      : undefined;
    const pathStyle = tag === 'path' && (parent.inUse || parent.clipTarget) && attrs.style
      ? styleRules.pathStyleTokens(node) : attrs.style;
    const path = tag === 'path' && (styleRules.hasTransforms || pathStyle)
      ? cssTransform(node, pathStyle ? parseInlineStyle(pathStyle) : emptyStyle, styleRules, parent, dpi)
      : undefined;
    const style = group?.style ?? path?.style ?? resolvedStyle(node);
    // Only a winning single scaleX replaces the path's SVG attribute.
    const scale = path && /^scalex\([^()]*\)$/i.test(style.transform ?? '')
      ? aroundOrigin(path.matrix, path.origin) : undefined;
    const localMat = group ? group.matrix : scale ?? (attrs.transform ? parseSvgTransform(attrs.transform) : undefined);
    let mat = localMat ? matMultiply(parent.matrix, localMat) : parent.matrix;
    if (styleRules.hidden(node, style)) return;
    // Unlike display:none, visibility is inherited and a descendant can override it.
    // Filter hidden leaves before the fast path for solid rectangles.
    const hidden = visibilityHidden(style.visibility ?? attrs.visibility, parent.hidden);
    if (!parent.measure && hidden && tag !== 'g' && tag !== 'a' && tag !== 'svg' && tag !== 'switch' && tag !== 'use') return;

    // Many plotted files consist of tens of thousands of simple paint cells.
    // Avoid constructing an intermediate stroke and re-sampling it as a fill.
    if (!parent.measure && tag === 'rect' && node !== pageRect && !options.outlinesOnly && !parent.viewport && !parent.clip && !parent.clipTarget &&
        style === emptyStyle && !attrs.rx && !attrs.ry && !attrs.mask && !attrs['clip-path'] && !attrs.visibility &&
        !attrs.opacity && !attrs['fill-opacity'] && !attrs.color && isNone(attrs.stroke ?? parent.stroke) &&
        !attrs['stroke-width'] && !attrs['font-size'] && !parent.dpiCoupled && !parent.hasDpiTransform &&
        plainNumber(attrs.x ?? '0') && plainNumber(attrs.y ?? '0') && plainNumber(attrs.width) && plainNumber(attrs.height) &&
        parent.opacity * parent.fillOpacity > 0) {
      const color = paintColor(attrs.fill ?? parent.fill, parent.current);
      if (color && color !== '#ffffff' && paintAlpha(attrs.fill ?? parent.fill, parent.current) === 1) {
        const x = Number(attrs.x ?? 0), y = Number(attrs.y ?? 0);
        const w = Number(attrs.width), h = Number(attrs.height);
        if (!(w > 0 && h > 0) || mat.a * mat.d === mat.b * mat.c || !reserveBudget(4)) return;
        const loop = [toCad(pt(x, y), mat), toCad(pt(x + w, y), mat), toCad(pt(x + w, y + h), mat), toCad(pt(x, y + h), mat)];
        for (const p of loop) drawing.add(p.x, p.y);
        commit({ id: createId(), layer: parent.layer, linetype: 'CONTINUOUS', lineweight: -1, ltscale: 1, visible: true,
          type: 'hatch', pattern: 'SOLID', angle: 0, scale: 1, loops: [loop], color, solidOpacity: parent.opacity * parent.fillOpacity });
        fillCount++;
        return;
      }
    }
    const paint = paints(parent, attrs, style);
    if (!parent.measure && !paint.opacity) return;
    // Skip only explicitly identified glyph outlines. Unmarked artwork may
    // be a part, regardless of how small it is or how much it resembles text.
    if (!parent.measure && !options.outlinesOnly && (tag === 'path' || tag === 'use') && !isNone(paint.fill) &&
        isNone(paint.stroke) && (attrs['data-glyph'] || /^#glyph\d+[-_]\d+$/i.test(attrs.href ?? attrs['xlink:href'] ?? ''))) {
      skipped.glyphs++;
      return;
    }
    const strokeAlpha = paint.opacity * paint.strokeOpacity * paintAlpha(paint.stroke, paint.current);
    const resolvedColor = paintColor(paint.stroke, paint.current) ?? paintColor(paint.fill, paint.current) ?? parent.color;
    let layer = parent.layer;
    if (!parent.measure && tag === 'g' && !parent.clipTarget && !parent.inUse && (attrs['inkscape:label'] || attrs['data-layer'] || attrs.id)) {
      const raw = attrs['inkscape:label'] || attrs['data-layer'] || attrs.id;
      layer = ensureLayer(ownSvg && !attrs['inkscape:label'] && !attrs['data-layer'] && raw.startsWith('layer-') ? raw.slice(6) : raw);
    }
    const rawFontSize = style['font-size'] ?? attrs['font-size'];
    const font = computedFontSize(rawFontSize, parent.fontSize, parent.fontSizePhysical, parent.dpiCoupled, dpi);
    const ctx: WalkCtx = {
      ...parent,
      inSwitch,
      hidden,
      hasDpiTransform: parent.hasDpiTransform || (parent.dpiCoupled && !!localMat && (localMat.e !== 0 || localMat.f !== 0)),
      matrix: mat,
      layer,
      color: resolvedColor,
      ...paint,
      fontSize: font.value,
      fontSizePhysical: font.physical,
      fontFamily: style['font-family'] ?? attrs['font-family'] ?? parent.fontFamily,
      textAnchor: style['text-anchor'] ?? attrs['text-anchor'] ?? parent.textAnchor,
    };
    const strokeWidth = style['stroke-width'] ?? attrs['stroke-width'];
    if (tag !== 'svg') {
      const sw = resolveStrokeWidth(strokeWidth, ctx, dpi);
      ctx.strokeWidth = sw.value;
      ctx.strokeWidthPhysical = sw.physical;
    }
    const em = ctx.fontSize ?? INITIAL_EM;
    const emPhysical = ctx.fontSize !== undefined ? ctx.fontSizePhysical : !ctx.dpiCoupled;
    const xLength = (v?: string) => resolveLength(v, ctx.width, ctx.widthPhysical, em, emPhysical, ctx.dpiCoupled, dpi);
    const yLength = (v?: string) => resolveLength(v, ctx.height, ctx.heightPhysical, em, emPhysical, ctx.dpiCoupled, dpi);
    const props: Props = {
      id: '',
      layer,
      color: resolvedColor,
      ...(strokeAlpha < 1 ? { transparency: Math.min(0.9, 1 - strokeAlpha) } : {}),
      linetype: 'CONTINUOUS' as const,
      // CAD stores a single width in mm. Use the RMS scale for non-uniform transforms.
      lineweight: ctx.strokeWidth === undefined ? -1 : ctx.strokeWidth * k / mmToDoc *
        Math.hypot(mat.a * scaleX, mat.b * scaleY, mat.c * scaleX, mat.d * scaleY) / Math.SQRT2,
      ltscale: 1,
      visible: true,
    };
    if (ctx.measure) {
      // Only display:none removes a shape from the geometry box. Paint,
      // visibility and clipping are handled later, during actual import.
      if (['path', 'polygon', 'polyline', 'rect', 'circle', 'ellipse', 'line'].includes(tag)) {
        drawShape(node, style, mat, props, ctx, xLength, yLength);
        return;
      }
      // An anchor is not a glyph box. Never use a partial box as the pivot.
      if (tag === 'text' || tag === 'image' || tag === 'textpath' || tag === 'foreignobject') throw UNRESOLVED_DISPLAY;
    }
    const mask = style.mask ?? attrs.mask;
    if (!ctx.measure && mask && !isNone(mask)) skipped.masks++;
    if (!ctx.measure && !applyClip(ctx, style['clip-path'] ?? attrs['clip-path'])) return;
    if (ctx.clipTarget && (attrs['clip-rule'] ?? style['clip-rule']) === 'evenodd') ctx.rule = 'evenodd';
    if (ctx.clipTarget && (tag === 'text' || tag === 'image')) return;
    if (!ctx.clipTarget && tag === 'rect' && !options.outlinesOnly && isNone(paint.stroke) &&
        paintColor(paint.fill, paint.current) === '#ffffff' && !attrs.rx && !attrs.ry && !style.rx && !style.ry) {
      const x = xLength(style.x ?? attrs.x).value, y = yLength(style.y ?? attrs.y).value;
      const p = toCad(pt(x, y), mat);
      const q = toCad(pt(x + xLength(rectSize(style.width ?? attrs.width)).value,
        y + yLength(rectSize(style.height ?? attrs.height)).value), mat);
      const top = toCad(pt(vp.vbMinX, vp.vbMinY), matIdentity());
      const bottom = toCad(pt(vp.vbMinX + vp.vbW, vp.vbMinY + vp.vbH), matIdentity());
      const text = next?.tag === 'text' && !next.attrs.transform && !attrs.transform
        ? toCad(pt(firstCoord(next.attrs.x, ctx.width, ctx.widthPhysical, em, emPhysical, ctx.dpiCoupled, dpi).value, firstCoord(next.attrs.y, ctx.height, ctx.heightPhysical, em, emPhysical, ctx.dpiCoupled, dpi).value), mat) : null;
      const behindText = text && text.x >= Math.min(p.x, q.x) && text.x <= Math.max(p.x, q.x) &&
        text.y >= Math.min(p.y, q.y) && text.y <= Math.max(p.y, q.y);
      if (behindText || Math.hypot(p.x - top.x, p.y - top.y, q.x - bottom.x, q.y - bottom.y) < eps) {
        skipped.backgrounds++;
        return;
      }
    }
    if ((options.outlinesOnly || tag === 'text') && !ctx.clipTarget &&
        (isNone(paint.stroke) || !strokeAlpha || parseFloat(paint.paintWidth) === 0) &&
        (tag === 'line' || isNone(paint.fill) || !paint.fillOpacity || !paintAlpha(paint.fill, paint.current)) &&
        ['path', 'polygon', 'polyline', 'rect', 'circle', 'ellipse', 'line', 'text'].includes(tag)) return;
    if (['path', 'polygon', 'polyline', 'rect', 'circle', 'ellipse', 'line'].includes(tag)) {
      const strokeOnly = !ctx.clip && !ctx.clipTarget && (options.outlinesOnly ||
        (isNone(paint.fill) && !isNone(paint.stroke) && strokeAlpha && parseFloat(paint.paintWidth) !== 0));
      if (strokeOnly && !ctx.viewport) {
        drawShape(node, style, mat, props, ctx, xLength, yLength);
        return;
      }
      const shapes: CadEntity[] = [];
      output = shapes;
      const box = bounds = new Bounds();
      try {
        drawShape(node, style, mat, props, ctx, xLength, yLength);
      } finally {
        output = doc.entities;
        bounds = drawing;
      }
      if (strokeOnly && ctx.viewport) {
        for (const shape of shapes) clipStroke(shape, ctx.viewport);
      } else if (shapes.length) paintShape(ctx, shapes, box, props);
      return;
    }

    switch (tag) {
      case 'g':
      case 'a':
        walk(node, ctx);
        return;
      case 'switch': {
        // Selection precedes painting. A hidden or empty match still consumes the
        // choice. Keep the full tree indexed so explicit references remain valid.
        if (node.selected === undefined) {
          node.selected = null;
          for (const child of node.children) {
            const matches = condition(child, true);
            if (matches === false) continue;
            if (matches) node.selected = child;
            break;
          }
        }
        if (node.selected) visitNode(node.selected, ctx);
        return;
      }
      case 'svg': {
        const x = xLength(attrs.x), y = yLength(attrs.y);
        const w = viewportOverride?.w ?? (attrs.width === undefined || attrs.width === 'auto'
          ? { value: ctx.width, physical: ctx.widthPhysical } : xLength(attrs.width));
        const h = viewportOverride?.h ?? (attrs.height === undefined || attrs.height === 'auto'
          ? { value: ctx.height, physical: ctx.heightPhysical } : yLength(attrs.height));
        if (!ctx.unitless && (w.value <= 0 || h.value <= 0)) return;
        mat = matMultiply(mat, matTranslate(x.value, y.value));
        if (!x.physical || !y.physical) ctx.hasDpiTransform = true;
        // The viewport is in parent units, before viewBox alignment or scaling.
        // A visible child still inherits any clipping imposed by its ancestors.
        if (!ctx.measure && hidesOverflow(attrs, style)) {
          if (!(w.value > 0 && h.value > 0) || mat.a * mat.d === mat.b * mat.c) return;
          const frame = [pt(0, 0), pt(w.value, 0), pt(w.value, h.value), pt(0, h.value)].map(p => toCad(p, mat));
          ctx.viewport = parent.viewport ? booleanLoops2D([parent.viewport], [frame], 'intersect')[0] : frame;
          if (!ctx.viewport) return;
        }
        const box = viewBox(attrs);
        const sized = !ctx.unitless || (attrs.width !== undefined && attrs.height !== undefined) || Boolean(viewportOverride?.w && viewportOverride?.h);
        if (box && sized && w.value > 0 && h.value > 0) {
          mat = matMultiply(mat, viewBoxMatrix(attrs, box, w.value, h.value));
          const boxPhysical = w.physical && h.physical;
          ctx.dpiCoupled = parent.dpiCoupled && !boxPhysical;
          ctx.width = box[2];
          ctx.height = box[3];
          ctx.widthPhysical = !ctx.dpiCoupled;
          ctx.heightPhysical = !ctx.dpiCoupled;
          if (rawFontSize !== undefined && rawFontSize !== 'inherit') {
            const innerFs = computedFontSize(rawFontSize, parent.fontSize, parent.fontSizePhysical, ctx.dpiCoupled, dpi);
            ctx.fontSize = innerFs.value;
            ctx.fontSizePhysical = innerFs.physical;
          }
        } else {
          ctx.width = box?.[2] ?? w.value;
          ctx.height = box?.[3] ?? h.value;
          ctx.widthPhysical = box ? !ctx.dpiCoupled : w.physical;
          ctx.heightPhysical = box ? !ctx.dpiCoupled : h.physical;
        }
        ctx.matrix = mat;
        const sw = resolveStrokeWidth(strokeWidth, ctx, dpi);
        ctx.strokeWidth = sw.value;
        ctx.strokeWidthPhysical = sw.physical;
        walk(node, ctx);
        return;
      }
      case 'use': {
        const href = (attrs.href ?? attrs['xlink:href'] ?? '').trim();
        if (!href) return;
        if (isExternalHref(href)) {
          if (!ctx.measure) skipped.externalRefs++;
          return;
        }
        const target = href.startsWith('#') ? ids.get(href.slice(1)) : undefined;
        if (!target) return;
        if (parent.useDepth >= MAX_USE_DEPTH || parent.useChain.includes(target)) {
          const msg = 'SVG <use> references nest too deeply or refer to themselves; those copies were skipped.';
          if (!warnings.includes(msg)) warnings.push(msg);
          return;
        }
        const ux = xLength(attrs.x), uy = yLength(attrs.y);
        const m = matMultiply(mat, matTranslate(ux.value, uy.value));
        const inner: WalkCtx = {
          ...ctx,
          hasDpiTransform: ctx.hasDpiTransform || !ux.physical || !uy.physical,
          matrix: m,
          inUse: true,
          useDepth: parent.useDepth + 1,
          useChain: [...parent.useChain, target],
        };
        if (target.tag === 'symbol' || target.tag === 'svg') {
          // The instance establishes a viewport. Resolve its dimensions with the use element's own font.
          const overrideW = attrs.width !== undefined && attrs.width !== 'auto' ? xLength(attrs.width) : undefined;
          const overrideH = attrs.height !== undefined && attrs.height !== 'auto' ? yLength(attrs.height) : undefined;
          const targetStyle = ctx.unitless ? resolvedStyle(target) : emptyStyle;
          if (ctx.unitless && !hidesOverflow(target.attrs, targetStyle)) {
            if (styleRules.hidden(target, targetStyle)) return;
            // Unitless instances historically applied the referenced transform inside the viewBox.
            const box = viewBox(target.attrs);
            const w = overrideW ?? xLength(target.attrs.width);
            const h = overrideH ?? yLength(target.attrs.height);
            const viewport = box && w.value > 0 && h.value > 0 ? matMultiply(m, viewBoxMatrix(target.attrs, box, w.value, h.value)) : m;
            const tMat = parseSvgTransform(target.attrs.transform);
            walk(target, {
              ...inner,
              hidden: visibilityHidden(targetStyle.visibility ?? target.attrs.visibility, inner.hidden),
              dpiCoupled: box && w.value > 0 && h.value > 0 ? (inner.dpiCoupled && !(w.physical && h.physical)) : inner.dpiCoupled,
              hasDpiTransform: inner.hasDpiTransform || (inner.dpiCoupled && (tMat.e !== 0 || tMat.f !== 0)),
              matrix: matMultiply(viewport, tMat),
              color: sanitizeColor(targetStyle.stroke) ?? sanitizeColor(target.attrs.stroke) ?? inner.color,
              ...paints(inner, target.attrs, targetStyle),
            });
          } else {
            visitNode({ ...target, tag: 'svg', selectorTag: target.tag }, inner, { w: overrideW, h: overrideH });
          }
        } else {
          visitNode(target, inner);
        }
        return;
      }
      case 'image': {
        // Raster content stays excluded. Validate its placement just like other viewport geometry.
        skipped.images++;
        xLength(attrs.x);
        yLength(attrs.y);
        if (attrs.width !== 'auto') xLength(attrs.width);
        if (attrs.height !== 'auto') yLength(attrs.height);
        const href = attrs.href ?? attrs['xlink:href'];
        if (href && isExternalHref(href)) skipped.externalRefs++;
        return;
      }
      case 'textpath':
        skipped.textPaths++;
        return;
      case 'text': {
        let inner = node.inner ?? '';
        if (/<(?:svg:)?textPath\b/i.test(inner)) {
          inner = inner.replace(/<(?:svg:)?textPath\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:svg:)?textPath\s*>)/gi, () => {
            skipped.textPaths++;
            return '';
          });
        }
        const rawFs = ctx.fontSize || 12;
        const rawFsPhysical = ctx.fontSize !== undefined && ctx.fontSize > 0 ? ctx.fontSizePhysical : !ctx.dpiCoupled;
        const anchor = ctx.textAnchor;
        const dx = firstCoord(attrs.dx, ctx.width, ctx.widthPhysical, em, emPhysical, ctx.dpiCoupled, dpi);
        const dy = firstCoord(attrs.dy, ctx.height, ctx.heightPhysical, em, emPhysical, ctx.dpiCoupled, dpi);
        const ax = firstCoord(attrs.x, ctx.width, ctx.widthPhysical, em, emPhysical, ctx.dpiCoupled, dpi);
        const ay = firstCoord(attrs.y, ctx.height, ctx.heightPhysical, em, emPhysical, ctx.dpiCoupled, dpi);
        const x0: ResolvedLength = { value: ax.value + (ctx.unitless ? 0 : dx.value), physical: ax.physical && (ctx.unitless || dx.physical) };
        const y0: ResolvedLength = { value: ay.value + (ctx.unitless ? 0 : dy.value), physical: ay.physical && (ctx.unitless || dy.physical) };
        const lines = svgTextLines(inner, x0, y0, ctx, dpi, skipped);
        const ma = mat.a * scaleX * k;
        const mb = -mat.b * scaleY * k;
        const mc = mat.c * scaleX * k;
        const md = -mat.d * scaleY * k;
        const xScale = Math.hypot(ma, mb);
        const yScale = xScale > 1e-12 ? Math.abs(ma * md - mb * mc) / xScale : Math.hypot(mc, md);
        const minHeight = 0.01 * mmToDoc;
        for (const line of lines) {
          if (!reserveBudget(1)) return;
          const pos = toCad(pt(line.x, line.y), mat);
          const pRight = toCad(pt(line.x + 10, line.y), mat);
          const rot = Math.atan2(pRight.y - pos.y, pRight.x - pos.x);
          const lineFs = line.fontSize ?? rawFs;
          const lineFsPhysical = line.fontSize !== undefined ? (line.fontSizePhysical ?? rawFsPhysical) : rawFsPhysical;
          const capEm = svgCapEm(line.fontFamily ?? ctx.fontFamily);
          const fontSize = Math.max(minHeight, lineFs * yScale * capEm);
          noteDpi(line.xPhysical && line.yPhysical && lineFsPhysical && !ctx.hasDpiTransform && ctx.strokeWidthPhysical);
          const text: CadEntity = {
            ...props,
            id: createId(),
            type: 'text',
            position: pos,
            text: line.text,
            height: fontSize,
            rotation: rot,
            align: anchor === 'middle' ? 'center' : anchor === 'end' ? 'right' : 'left',
          };
          const visible = ctx.viewport ? clipEntitiesToPolygon([text], ctx.viewport)[0] : text;
          if (visible?.type !== 'text') continue;
          textCount++;
          bounds.add(visible.position.x, visible.position.y);
          push(visible);
        }
        return;
      }
      default:
        if (inSwitch) {
          warnUnresolved(true);
          return;
        }
        // Unknown containers (e.g. editor-specific groups) may still hold drawing elements.
        walk(node, ctx);

    }
  };

  const drawShape = (
    node: SvgNode, style: SvgNode['attrs'], mat: Matrix2D, props: Props, ctx: WalkCtx,
    xLength: (v?: string) => ResolvedLength, yLength: (v?: string) => ResolvedLength,
  ) => {
    const { attrs, tag } = node;
    switch (tag) {
      case 'line': {
        const x1 = xLength(attrs.x1), y1 = yLength(attrs.y1);
        const x2 = xLength(attrs.x2), y2 = yLength(attrs.y2);
        if (ctx.measure) {
          const a = matApply(mat, pt(x1.value, y1.value)), b = matApply(mat, pt(x2.value, y2.value));
          ctx.measure.add(a.x, a.y);
          ctx.measure.add(b.x, b.y);
          return;
        }
        const p1 = toCad(pt(x1.value, y1.value), mat);
        const p2 = toCad(pt(x2.value, y2.value), mat);
        if (!reserveBudget(2)) return;
        noteDpi(x1.physical && y1.physical && x2.physical && y2.physical && !ctx.hasDpiTransform && ctx.strokeWidthPhysical);
        bounds.add(p1.x, p1.y);
        bounds.add(p2.x, p2.y);
        push({ ...props, id: createId(), type: 'line', p1, p2 });
        return;
      }
      case 'rect': {
        const xr = xLength(style.x ?? attrs.x), yr = yLength(style.y ?? attrs.y);
        const wr = xLength(rectSize(style.width ?? attrs.width));
        const hr = yLength(rectSize(style.height ?? attrs.height));
        const x = xr.value, y = yr.value, w = wr.value, h = hr.value;
        if (!(w > 0 && h > 0)) return;
        // Desk2D's page background is not part of the drawing.
        if (svgAttrs?.viewBox && node === pageRect && !attrs.stroke && !attrs.transform && !attrs.style && vp.vbW > 0 &&
          Math.abs(x - vp.vbMinX) <= 1e-6 * vp.vbW && Math.abs(y - vp.vbMinY) <= 1e-6 * vp.vbH &&
          Math.abs(w - vp.vbW) <= 1e-6 * vp.vbW && Math.abs(h - vp.vbH) <= 1e-6 * vp.vbH) {
          skipped.backgrounds++;
          return;
        }
        const rawX = rectSize(style.rx ?? attrs.rx), rawY = rectSize(style.ry ?? attrs.ry);
        const givenX = rawX === undefined ? undefined : xLength(rawX);
        const givenY = rawY === undefined ? undefined : yLength(rawY);
        let rx = givenX?.value ?? givenY?.value ?? 0;
        let ry = givenY?.value ?? givenX?.value ?? 0;
        if (ctx.unitless && style.rx === undefined && style.ry === undefined) {
          if (!(rx > 0)) rx = ry > 0 ? ry : 0;
          if (!(ry > 0)) ry = rx;
        } else if (!(rx > 0 && ry > 0)) rx = ry = 0;
        rx = Math.min(rx, w / 2);
        ry = Math.min(ry, h / 2);
        const rxPhysical = rx > 0 ? (givenX?.physical ?? givenY?.physical ?? true) : true;
        const ryPhysical = ry > 0 ? (givenY?.physical ?? givenX?.physical ?? true) : true;
        const segs: PathSeg[] = rx > 0 && ry > 0
          ? [
              { k: 'L', x: x + w - rx, y },
              { k: 'A', rx, ry, rot: 0, fa: 0, fs: 1, x: x + w, y: y + ry },
              { k: 'L', x: x + w, y: y + h - ry },
              { k: 'A', rx, ry, rot: 0, fa: 0, fs: 1, x: x + w - rx, y: y + h },
              { k: 'L', x: x + rx, y: y + h },
              { k: 'A', rx, ry, rot: 0, fa: 0, fs: 1, x, y: y + h - ry },
              { k: 'L', x, y: y + ry },
              { k: 'A', rx, ry, rot: 0, fa: 0, fs: 1, x: x + rx, y },
            ]
          : [{ k: 'L', x: x + w, y }, { k: 'L', x: x + w, y: y + h }, { k: 'L', x, y: y + h }];
        const before = output.length;
        emitSubpath({ x0: x + rx, y0: y, segs, closed: true }, mat, props, ctx.measure);
        if (output.length > before) {
          noteDpi(xr.physical && yr.physical && wr.physical && hr.physical && rxPhysical && ryPhysical && !ctx.hasDpiTransform && ctx.strokeWidthPhysical);
        }
        return;
      }
      case 'circle':
      case 'ellipse': {
        const em = ctx.fontSize ?? INITIAL_EM;
        const emPhysical = ctx.fontSize !== undefined ? ctx.fontSizePhysical : !ctx.dpiCoupled;
        const circle = tag === 'circle';
        const cxr = xLength(style.cx ?? attrs.cx);
        const cyr = yLength(style.cy ?? attrs.cy);
        const radius = circle
          ? resolveLength(style.r ?? attrs.r, diagonal(ctx), ctx.widthPhysical && ctx.heightPhysical, em, emPhysical, ctx.dpiCoupled, dpi)
          : undefined;
        const rx = style.rx ?? attrs.rx, ry = style.ry ?? attrs.ry;
        const rxr = radius ?? (rx === undefined || rx === 'auto' ? undefined : xLength(rx));
        const ryr = radius ?? (ry === undefined || ry === 'auto' ? undefined : yLength(ry));
        // A CSS radius also supplies the other auto axis on otherwise unitless pages.
        const legacyRadii = ctx.unitless && style.rx === undefined && style.ry === undefined;
        const rx0 = rxr?.value ?? (legacyRadii ? 0 : ryr?.value ?? 0);
        const ry0 = ryr?.value ?? (legacyRadii ? 0 : rxr?.value ?? 0);
        if (!(rx0 > 0 && ry0 > 0)) return;
        if (ctx.measure) {
          const c = matApply(mat, pt(cxr.value, cyr.value));
          const dx = Math.hypot(mat.a * rx0, mat.c * ry0), dy = Math.hypot(mat.b * rx0, mat.d * ry0);
          ctx.measure.add(c.x - dx, c.y - dy);
          ctx.measure.add(c.x + dx, c.y + dy);
          return;
        }
        if (!reserveBudget(1)) return;
        const rxPhysical = rxr?.physical ?? ryr?.physical ?? true;
        const ryPhysical = ryr?.physical ?? rxr?.physical ?? true;
        noteDpi(cxr.physical && cyr.physical && rxPhysical && ryPhysical && !ctx.hasDpiTransform && ctx.strokeWidthPhysical);
        const cx = cxr.value, cy = cyr.value;
        const c = toCad(pt(cx, cy), mat);
        const ue = toCad(pt(cx + rx0, cy), mat);
        const ve = toCad(pt(cx, cy + ry0), mat);
        // The image of an ellipse under any affine transform (also skew) is an exact ellipse.
        const e = paramEllipse(c, { x: ue.x - c.x, y: ue.y - c.y }, { x: ve.x - c.x, y: ve.y - c.y });
        bounds.addEllipseArc(e, 0, Math.PI * 2);
        if (e.circle) push({ ...props, id: createId(), type: 'circle', center: c, radius: e.rx });
        else push({ ...props, id: createId(), type: 'ellipse', center: c, rx: e.rx, ry: e.ry, rotation: e.rotation });
        return;
      }
      case 'polyline':
      case 'polygon': {
        checkEntityBudget();
        const nums = (attrs.points ?? '').trim().split(/[\s,]+/).map(Number).filter(Number.isFinite);
        if (ctx.measure) {
          for (let i = 0; i + 1 < nums.length; i += 2) {
            const p = matApply(mat, pt(nums[i], nums[i + 1]));
            ctx.measure.add(p.x, p.y);
          }
          return;
        }
        const verts: PolylineVertex[] = [];
        let polyTruncated = false;
        for (let i = 0; i + 1 < nums.length; i += 2) {
          if (totalVertices + verts.length >= maxTotalVertices) {
            polyTruncated = true;
            vertexTruncated = true;
            break;
          }
          pushBulgeVertex(verts, toCad(pt(nums[i], nums[i + 1]), mat), 0, eps);
        }
        let closed = tag === 'polygon' && !polyTruncated;
        if (closed && verts.length > 2) {
          const a = verts[0], b = verts[verts.length - 1];
          if (Math.abs(a.x - b.x) <= eps && Math.abs(a.y - b.y) <= eps) verts.pop();
        }
        if (verts.length < 2) closed = false;
        if (verts.length >= 2) {
          totalVertices += verts.length;
          for (const v of verts) bounds.add(v.x, v.y);
          noteDpi(!ctx.dpiCoupled && !ctx.hasDpiTransform && ctx.strokeWidthPhysical);
          // Never invent a fake closing chord on a truncated <polygon>: emit truncated polygons open!
          push({ ...props, id: createId(), type: 'polyline', vertices: verts, closed });
        }
        if (vertexTruncated) stopped = true;
        return;
      }
      case 'path': {
        const data = style.d ?? attrs.d;
        if (!data) return;
        if (style.d === UNRESOLVED_PATH) throw UNRESOLVED_DISPLAY;
        if (ctx.measure && !style.d) {
          measureBudget -= data.length;
          if (measureBudget < 0) throw UNRESOLVED_DISPLAY;
        }
        checkEntityBudget();
        if (maxTotalVertices - totalVertices < 2) {
          if (style.d) throw new SvgLimitError({ kind: 'vertices', max: maxTotalVertices });
          vertexTruncated = true;
          stopped = true;
          return;
        }
        const parsed = style.d ? cssPath(data, !!ctx.measure) : parseSvgPathSegments(data);
        if (parsed.truncated && ctx.measure) throw UNRESOLVED_DISPLAY;
        if (parsed.truncated) {
          vertexTruncated = true;
          const msg = 'SVG <path> was truncated after hitting command/vertex safety limit.';
          if (!warnings.includes(msg)) warnings.push(msg);
        }
        const before = output.length;
        for (const sp of parsed.subpaths) {
          if (stopped) break;
          emitSubpath(sp, mat, props, ctx.measure);
        }
        if (output.length > before) {
          noteDpi(!ctx.dpiCoupled && !ctx.hasDpiTransform && ctx.strokeWidthPhysical);
        }
        if (parsed.truncated) stopped = true;
        return;
      }
    }
  };

  const rootCtx: WalkCtx = {
    hidden: false,
    unitless,
    dpiCoupled: vp.dpiCoupled,
    hasDpiTransform: false,
    current: 'black', stroke: 'none', rule: 'nonzero', opacity: 1, ownOpacity: 1, fillOpacity: 1, strokeOpacity: 1, paintWidth: '1',
    matrix: matIdentity(),
    width: vp.vbW || NaN,
    height: vp.vbH || NaN,
    widthPhysical: vp.widthPhysical,
    heightPhysical: vp.heightPhysical,
    fontSizePhysical: vp.fontSizePhysical,
    strokeWidthPhysical: true,
    layer: defaultLayer,
    color: 'BYLAYER',
    fill: 'black',
    inUse: false,
    useDepth: 0,
    useChain: [],
  };
  if (svgNode) {
    try {
      if (vp.invalid) throw INVALID_LENGTH;
      rootCtx.fontSize = vp.fontSize;
      const rootMat = parseSvgTransform(svgAttrs?.transform);
      const rootSw = resolveStrokeWidth(rootStyle['stroke-width'] ?? svgAttrs?.['stroke-width'], rootCtx, dpi);
      if (!styleRules.hidden(svgNode, rootStyle)) walk(svgNode, {
        ...rootCtx,
        hidden: visibilityHidden(rootStyle.visibility ?? svgNode.attrs.visibility, false),
        hasDpiTransform: vp.dpiCoupled && (rootMat.e !== 0 || rootMat.f !== 0),
        matrix: rootMat,
        color: sanitizeColor(rootStyle.stroke) ?? sanitizeColor(svgAttrs?.stroke) ?? 'BYLAYER',
        ...paints(rootCtx, svgNode.attrs, rootStyle),
        strokeWidth: rootSw.value,
        strokeWidthPhysical: rootSw.physical,
        fontFamily: rootStyle['font-family'] ?? svgAttrs?.['font-family'],
        textAnchor: rootStyle['text-anchor'] ?? svgAttrs?.['text-anchor'],
      });
    } catch (error) {
      if (error !== INVALID_LENGTH) throw error;
      skipped.invalidLengths++;
    }
  }

  if (vertexTruncated) {
    if (cssPaths.size) throw new SvgLimitError({ kind: 'vertices', max: maxTotalVertices });
    const msg = `SVG import reached vertex safety cap (${maxTotalVertices}); remaining geometry was truncated.`;
    if (!warnings.includes(msg)) warnings.push(msg);
  }

  let sizeMm = { width: 0, height: 0 };
  if (Number.isFinite(bounds.minX)) {
    const toMm = UNIT_TO_MM[targetUnits];
    sizeMm = { width: (bounds.maxX - bounds.minX) * toMm, height: (bounds.maxY - bounds.minY) * toMm };
  }

  return {
    doc, entityCount: doc.entities.length, layersCreated, warnings,
    sizeMm, physical: options.scale === undefined && (doc.entities.length > 0 ? !usedDpi : vp.physical), dpi, skipped, fillCount, textCount,
  };
}
