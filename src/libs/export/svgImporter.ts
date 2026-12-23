import {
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
  CadUnit,
  createBlankDocument,
  createId,
  Layer,
} from '@core/index';

/**
 * FR-031: Pure TypeScript SVG Importer (SVGIMPORT) — ZERO external dependencies!
 * Spec-compliant cursor-based path parser (compact arc flags 01/10/00/11, uppercase E exponents),
 * physical unit + viewBox SVG 2 viewport transform, <defs>/<clipPath>/<mask> exclusion,
 * XML entity decoding, inline style & <g> stroke/fill inheritance, affine ellipse/text rotation,
 * and strict size/depth/entity caps.
 */

export interface SvgImportOptions {
  dpi?: number;
  scale?: number;
  targetUnits?: CadUnit;
  defaultLayer?: string;
  curveSteps?: number;
  maxEntities?: number;
}

export interface SvgImportResult {
  doc: CadDocument;
  entityCount: number;
  layersCreated: string[];
  warnings: string[];
}

const UNIT_TO_MM: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };
const SKIP_CONTAINER_TAGS = new Set(['defs', 'clippath', 'mask', 'symbol', 'pattern', 'marker', 'style', 'script', 'metadata', 'title', 'desc']);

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

function parseInlineStyle(styleStr: string | undefined): Record<string, string> {
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  if (!styleStr) return out;
  for (const decl of styleStr.split(';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const k = decl.slice(0, colon).trim().toLowerCase();
    const v = decl.slice(colon + 1).trim();
    if (k && v && k !== '__proto__' && k !== 'constructor' && k !== 'prototype') out[k] = v;
  }
  return out;
}

function parsePhysicalMm(val: string | undefined, dpi = 96): { mm: number; hasPhysicalUnit: boolean } | null {
  if (!val) return null;
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(mm|cm|m|in|pt|pc|px)?\s*$/i.exec(val);
  if (!m) return null;
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return null;
  const u = (m[2] ?? 'px').toLowerCase();
  switch (u) {
    case 'mm': return { mm: n, hasPhysicalUnit: true };
    case 'cm': return { mm: n * 10, hasPhysicalUnit: true };
    case 'm': return { mm: n * 1000, hasPhysicalUnit: true };
    case 'in': return { mm: n * 25.4, hasPhysicalUnit: true };
    case 'pt': return { mm: (n * 25.4) / 72, hasPhysicalUnit: true };
    case 'pc': return { mm: (n * 25.4) / 6, hasPhysicalUnit: true };
    default: return { mm: (n * 25.4) / dpi, hasPhysicalUnit: false };
  }
}

function parseUserCoord(val: string | undefined, dpi = 96): number {
  if (!val) return 0;
  const m = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(mm|cm|in|pt|pc|px)?\s*$/i.exec(val);
  if (!m) {
    const fallback = Number(val);
    return Number.isFinite(fallback) ? fallback : 0;
  }
  const n = Number(m[1]);
  if (!Number.isFinite(n)) return 0;
  const u = (m[2] ?? 'px').toLowerCase();
  const pxPerMm = dpi / 25.4;
  switch (u) {
    case 'mm': return n * pxPerMm;
    case 'cm': return n * 10 * pxPerMm;
    case 'in': return n * dpi;
    case 'pt': return (n * dpi) / 72;
    case 'pc': return (n * dpi) / 6;
    default: return n;
  }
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

function sampleSvgArc(
  x1: number,
  y1: number,
  rxIn: number,
  ryIn: number,
  xAxisRotDeg: number,
  largeArc: number,
  sweep: number,
  x2: number,
  y2: number,
  steps = 16,
): Point2D[] {
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx < 1e-9 || ry < 1e-9 || (Math.abs(x1 - x2) < 1e-9 && Math.abs(y1 - y2) < 1e-9)) {
    return [pt(x2, y2)];
  }
  const phi = (xAxisRotDeg * Math.PI) / 180;
  const cosPhi = Math.cos(phi), sinPhi = Math.sin(phi);
  const dx2 = (x1 - x2) / 2, dy2 = (y1 - y2) / 2;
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
  const coef = (largeArc === sweep ? -1 : 1) * (den > 1e-12 ? Math.sqrt(num / den) : 0);
  const cxp = coef * ((rx * y1p) / ry);
  const cyp = coef * (-(ry * x1p) / rx);

  const cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2;
  const cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2;

  const vecAngle = (ux: number, uy: number, vx: number, vy: number): number => {
    const dot = ux * vx + uy * vy;
    const lenProd = Math.hypot(ux, uy) * Math.hypot(vx, vy);
    const ratio = lenProd > 1e-12 ? Math.max(-1, Math.min(1, dot / lenProd)) : 1;
    return (ux * vy - uy * vx < 0 ? -1 : 1) * Math.acos(ratio);
  };

  const theta1 = vecAngle(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry);
  let dTheta = vecAngle((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry);
  if (!sweep && dTheta > 0) dTheta -= Math.PI * 2;
  if (sweep && dTheta < 0) dTheta += Math.PI * 2;

  const out: Point2D[] = [];
  for (let i = 1; i <= steps; i++) {
    const t = theta1 + (dTheta * i) / steps;
    const xr = rx * Math.cos(t), yr = ry * Math.sin(t);
    out.push(pt(cosPhi * xr - sinPhi * yr + cx, sinPhi * xr + cosPhi * yr + cy));
  }
  return out;
}

/**
 * Spec-compliant cursor-based SVG 2 path parser:
 * handles compact arc flags (`A 10 10 0 0120,0`), `[eE]` exponents, and guarantees forward progress on every step.
 */
function parseSvgPath(
  d: string,
  curveSteps: number,
  maxPoints = 250000,
): { subpaths: Array<{ points: Point2D[]; closed: boolean }>; truncated: boolean } {
  const n = d.length;
  let pos = 0;
  const skipSep = () => {
    while (pos < n && (d[pos] === ',' || /\s/.test(d[pos]))) pos++;
  };
  const readNum = (): number | null => {
    skipSep();
    if (pos >= n) return null;
    const sub = d.slice(pos);
    const m = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(sub);
    if (!m) return null;
    const val = Number(m[0]);
    if (!Number.isFinite(val)) return null;
    pos += m[0].length;
    return val;
  };
  const readFlag = (): number | null => {
    skipSep();
    if (pos < n && (d[pos] === '0' || d[pos] === '1')) {
      return Number(d[pos++]);
    }
    return null;
  };
  const peekIsNum = (): boolean => {
    skipSep();
    if (pos >= n) return false;
    return /[0-9.+-]/.test(d[pos]);
  };

  const subpaths: Array<{ points: Point2D[]; closed: boolean }> = [];
  let curPts: Point2D[] = [];
  let cx = 0, cy = 0, sx = 0, sy = 0, lastCtrlX = 0, lastCtrlY = 0;
  let cmd = '';
  let lastCmd = '';
  let guard = 0;
  const maxCmds = 200000;
  let emittedPts = 0;
  let truncated = false;

  const flush = (closed: boolean) => {
    if (curPts.length >= 2) {
      subpaths.push({ points: curPts, closed });
      emittedPts += curPts.length;
    }
    curPts = [];
  };
  const pushPt = (p: Point2D): boolean => {
    if (emittedPts + curPts.length >= maxPoints) {
      truncated = true;
      return false;
    }
    curPts.push(p);
    return true;
  };

  while (pos < n) {
    skipSep();
    if (pos >= n) break;
    if (++guard > maxCmds) {
      truncated = true;
      break;
    }
    const nextIsClose = d[pos] === 'Z' || d[pos] === 'z';
    // A zero-vertex `Z`/`z` close command MUST still execute even when vertex budget is full so closed topology is preserved!
    if (!nextIsClose && emittedPts + curPts.length >= maxPoints) {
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

    if (up === 'Z') {
      flush(true);
      cx = sx;
      cy = sy;
      lastCmd = cmd;
      continue;
    }

    // SVG 2 §9.3.3: if a drawing command follows Z without an explicit M, the new subpath
    // begins at the restored initial point (cx, cy) = (sx, sy) of the closed subpath!
    const ensureCurSeeded = (): boolean => {
      if (curPts.length === 0) {
        sx = cx;
        sy = cy;
        return pushPt(pt(cx, cy));
      }
      return true;
    };

    if (up === 'M') {
      const x = readNum(), y = readNum();
      if (x === null || y === null) break;
      flush(false);
      cx = x + (rel ? cx : 0);
      cy = y + (rel ? cy : 0);
      sx = cx;
      sy = cy;
      if (!pushPt(pt(cx, cy))) break;
      lastCmd = cmd;
      cmd = rel ? 'l' : 'L';
      while (peekIsNum()) {
        if (emittedPts + curPts.length >= maxPoints) {
          truncated = true;
          break;
        }
        const lx = readNum(), ly = readNum();
        if (lx === null || ly === null) break;
        cx = lx + (rel ? cx : 0);
        cy = ly + (rel ? cy : 0);
        if (!pushPt(pt(cx, cy))) break;
      }
      if (truncated) break;
    } else if (up === 'L') {
      const x = readNum(), y = readNum();
      if (x === null || y === null) break;
      if (!ensureCurSeeded()) break;
      cx = x + (rel ? cx : 0);
      cy = y + (rel ? cy : 0);
      if (!pushPt(pt(cx, cy))) break;
      lastCmd = cmd;
    } else if (up === 'H') {
      const x = readNum();
      if (x === null) break;
      if (!ensureCurSeeded()) break;
      cx = x + (rel ? cx : 0);
      if (!pushPt(pt(cx, cy))) break;
      lastCmd = cmd;
    } else if (up === 'V') {
      const y = readNum();
      if (y === null) break;
      if (!ensureCurSeeded()) break;
      cy = y + (rel ? cy : 0);
      if (!pushPt(pt(cx, cy))) break;
      lastCmd = cmd;
    } else if (up === 'C') {
      const x1 = readNum(), y1 = readNum(), x2 = readNum(), y2 = readNum(), x = readNum(), y = readNum();
      if (x1 === null || y1 === null || x2 === null || y2 === null || x === null || y === null) break;
      if (!ensureCurSeeded()) break;
      const ax1 = x1 + (rel ? cx : 0), ay1 = y1 + (rel ? cy : 0);
      const ax2 = x2 + (rel ? cx : 0), ay2 = y2 + (rel ? cy : 0);
      const ax = x + (rel ? cx : 0), ay = y + (rel ? cy : 0);
      for (let s = 1; s <= curveSteps; s++) {
        const t = s / curveSteps, u = 1 - t;
        if (
          !pushPt(
            pt(
              u * u * u * cx + 3 * u * u * t * ax1 + 3 * u * t * t * ax2 + t * t * t * ax,
              u * u * u * cy + 3 * u * u * t * ay1 + 3 * u * t * t * ay2 + t * t * t * ay,
            ),
          )
        ) {
          break;
        }
      }
      if (truncated) break;
      lastCtrlX = ax2;
      lastCtrlY = ay2;
      cx = ax;
      cy = ay;
      lastCmd = cmd;
    } else if (up === 'S') {
      const x2 = readNum(), y2 = readNum(), x = readNum(), y = readNum();
      if (x2 === null || y2 === null || x === null || y === null) break;
      if (!ensureCurSeeded()) break;
      const ax1 = lastCmd.toUpperCase() === 'C' || lastCmd.toUpperCase() === 'S' ? 2 * cx - lastCtrlX : cx;
      const ay1 = lastCmd.toUpperCase() === 'C' || lastCmd.toUpperCase() === 'S' ? 2 * cy - lastCtrlY : cy;
      const ax2 = x2 + (rel ? cx : 0), ay2 = y2 + (rel ? cy : 0);
      const ax = x + (rel ? cx : 0), ay = y + (rel ? cy : 0);
      for (let s = 1; s <= curveSteps; s++) {
        const t = s / curveSteps, u = 1 - t;
        if (
          !pushPt(
            pt(
              u * u * u * cx + 3 * u * u * t * ax1 + 3 * u * t * t * ax2 + t * t * t * ax,
              u * u * u * cy + 3 * u * u * t * ay1 + 3 * u * t * t * ay2 + t * t * t * ay,
            ),
          )
        ) {
          break;
        }
      }
      if (truncated) break;
      lastCtrlX = ax2;
      lastCtrlY = ay2;
      cx = ax;
      cy = ay;
      lastCmd = cmd;
    } else if (up === 'Q') {
      const x1 = readNum(), y1 = readNum(), x = readNum(), y = readNum();
      if (x1 === null || y1 === null || x === null || y === null) break;
      if (!ensureCurSeeded()) break;
      const ax1 = x1 + (rel ? cx : 0), ay1 = y1 + (rel ? cy : 0);
      const ax = x + (rel ? cx : 0), ay = y + (rel ? cy : 0);
      for (let s = 1; s <= curveSteps; s++) {
        const t = s / curveSteps, u = 1 - t;
        if (!pushPt(pt(u * u * cx + 2 * u * t * ax1 + t * t * ax, u * u * cy + 2 * u * t * ay1 + t * t * ay))) {
          break;
        }
      }
      if (truncated) break;
      lastCtrlX = ax1;
      lastCtrlY = ay1;
      cx = ax;
      cy = ay;
      lastCmd = cmd;
    } else if (up === 'T') {
      const x = readNum(), y = readNum();
      if (x === null || y === null) break;
      if (!ensureCurSeeded()) break;
      const ax1 = lastCmd.toUpperCase() === 'Q' || lastCmd.toUpperCase() === 'T' ? 2 * cx - lastCtrlX : cx;
      const ay1 = lastCmd.toUpperCase() === 'Q' || lastCmd.toUpperCase() === 'T' ? 2 * cy - lastCtrlY : cy;
      const ax = x + (rel ? cx : 0), ay = y + (rel ? cy : 0);
      for (let s = 1; s <= curveSteps; s++) {
        const t = s / curveSteps, u = 1 - t;
        if (!pushPt(pt(u * u * cx + 2 * u * t * ax1 + t * t * ax, u * u * cy + 2 * u * t * ay1 + t * t * ay))) {
          break;
        }
      }
      if (truncated) break;
      lastCtrlX = ax1;
      lastCtrlY = ay1;
      cx = ax;
      cy = ay;
      lastCmd = cmd;
    } else if (up === 'A') {
      const rx = readNum(), ry = readNum(), rot = readNum();
      const large = readFlag(), sweep = readFlag();
      const x = readNum(), y = readNum();
      if (rx === null || ry === null || rot === null || large === null || sweep === null || x === null || y === null) break;
      if (!ensureCurSeeded()) break;
      const ax = x + (rel ? cx : 0), ay = y + (rel ? cy : 0);
      for (const ap of sampleSvgArc(cx, cy, rx, ry, rot, large, sweep, ax, ay, Math.max(8, curveSteps))) {
        if (!pushPt(ap)) break;
      }
      if (truncated) break;
      cx = ax;
      cy = ay;
      lastCmd = cmd;
    } else {
      break;
    }

    if (pos === beforePos) break; // Guaranteed forward-progress guard
  }
  flush(false);
  return { subpaths, truncated };
}

/** First number of an SVG coordinate list (`x="10 20 30"` positions each glyph; the run starts at the first). */
function firstCoord(val: string | undefined, dpi: number): number {
  return parseUserCoord(val?.trim().split(/[\s,]+/)[0], dpi);
}

/** Length that may be given in `em` (relative to the font size), else as an SVG user coordinate. */
function svgLengthEm(val: string | undefined, fontSize: number, dpi: number): number {
  const em = val ? /^\s*([+-]?(?:\d+\.?\d*|\.\d+))\s*em\s*$/i.exec(val) : null;
  return em ? Number(em[1]) * fontSize : firstCoord(val, dpi);
}

/**
 * Split the content of an SVG `<text>` into its rendered lines. A `<tspan>` with its own `x` or `y` starts a new
 * line (the usual way exporters write multi-line labels such as a room name over its area); other tspans run on.
 */
function svgTextLines(inner: string, x0: number, y0: number, fontSize: number, dpi: number): Array<{ x: number; y: number; text: string }> {
  const lines: Array<{ x: number; y: number; text: string }> = [{ x: x0, y: y0, text: '' }];
  const re = /<tspan\b([^>]*?)(\/?)>|<\/tspan\s*>|<[^>]*>|([^<]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(inner))) {
    const cur = lines[lines.length - 1];
    if (m[3] !== undefined) {
      cur.text += decodeXmlEntities(m[3]);
    } else if (m[1] !== undefined) {
      const a = parseAttrs(m[1]);
      if (a.x === undefined && a.y === undefined) continue;
      const x = a.x !== undefined ? firstCoord(a.x, dpi) : cur.x;
      const y = (a.y !== undefined ? firstCoord(a.y, dpi) : cur.y) + svgLengthEm(a.dy, fontSize, dpi);
      if (cur.text.trim()) lines.push({ x, y, text: '' });
      else {
        cur.x = x;
        cur.y = y;
      }
    }
  }
  return lines
    .map((l) => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() }))
    .filter((l) => l.text);
}

export function importSvgToCadDocument(
  svgText: string,
  name = 'SVG Import',
  options: SvgImportOptions = {},
): SvgImportResult {
  const warnings: string[] = [];
  if (svgText.length > 10_000_000) {
    warnings.push('SVG input exceeds 10 MB safety cap; import aborted.');
    return { doc: createBlankDocument(name, options.targetUnits ?? 'mm'), entityCount: 0, layersCreated: [], warnings };
  }

  const dpi = options.dpi ?? 96;
  const targetUnits: CadUnit = options.targetUnits ?? 'mm';
  const defaultLayer = options.defaultLayer ?? 'SVG_IMPORT';
  const curveSteps = Math.max(4, Math.min(48, options.curveSteps ?? 12));
  const maxEntities = Math.max(100, options.maxEntities ?? 50000);

  const doc = createBlankDocument(name, targetUnits);
  const layerNames = new Set<string>(doc.layers.map((l) => l.name));
  const layersCreated: string[] = [];

  const ensureLayer = (layerName: string): string => {
    const clean = layerName.replace(/[^\w\-. ]+/g, '_').trim() || defaultLayer;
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
  ensureLayer(defaultLayer);

  // SVG 2 viewport transform: combine physical width/height, viewBox, and preserveAspectRatio (default xMidYMid meet) -> mm -> targetUnits
  let vbMinX = 0, vbMinY = 0, vbW = 0, vbH = 0;
  let userToMmX = 25.4 / dpi;
  let userToMmY = 25.4 / dpi;
  let offsetMmX = 0;
  let offsetMmY = 0;
  let viewportHeightMm = 0;
  const svgOpenMatch = /<svg\b([^>]*)>/i.exec(svgText);
  if (svgOpenMatch) {
    const svgAttrs = parseAttrs(svgOpenMatch[1]);
    const physW = parsePhysicalMm(svgAttrs.width, dpi);
    const physH = parsePhysicalMm(svgAttrs.height, dpi);
    const parRaw = (svgAttrs.preserveAspectRatio ?? 'xMidYMid meet').trim().split(/\s+/);
    const parAlign = parRaw[0] || 'xMidYMid';
    const parMeetSlice = parRaw[1] || 'meet';
    if (svgAttrs.viewBox) {
      const vb = svgAttrs.viewBox.trim().split(/[\s,]+/).map(Number);
      if (vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0) {
        [vbMinX, vbMinY, vbW, vbH] = vb;
        if (physW && physW.mm > 0 && physH && physH.mm > 0) {
          viewportHeightMm = physH.mm;
          const sx = physW.mm / vbW;
          const sy = physH.mm / vbH;
          if (parAlign === 'none') {
            userToMmX = sx;
            userToMmY = sy;
          } else {
            const uniform = parMeetSlice === 'slice' ? Math.max(sx, sy) : Math.min(sx, sy);
            userToMmX = uniform;
            userToMmY = uniform;
            const extraW = physW.mm - vbW * uniform;
            const extraH = physH.mm - vbH * uniform;
            if (parAlign.startsWith('xMid')) offsetMmX = extraW * 0.5;
            else if (parAlign.startsWith('xMax')) offsetMmX = extraW;
            if (parAlign.endsWith('YMid')) offsetMmY = extraH * 0.5;
            else if (parAlign.endsWith('YMax')) offsetMmY = extraH;
          }
        } else if (physW && physW.mm > 0) {
          userToMmX = userToMmY = physW.mm / vbW;
          viewportHeightMm = vbH * userToMmY;
        } else if (physH && physH.mm > 0) {
          userToMmX = userToMmY = physH.mm / vbH;
          viewportHeightMm = physH.mm;
        } else {
          viewportHeightMm = vbH * userToMmY;
        }
      }
    } else if (physH && physH.mm > 0) {
      vbH = parseUserCoord(svgAttrs.height, dpi);
      viewportHeightMm = physH.mm;
    }
  }

  const mmToDoc = 1 / UNIT_TO_MM[targetUnits];
  const scaleX = (options.scale ?? userToMmX) * mmToDoc;
  const scaleY = (options.scale ?? userToMmY) * mmToDoc;
  const cadOffsetX = options.scale !== undefined ? 0 : offsetMmX * mmToDoc;
  const cadOffsetY = options.scale !== undefined ? 0 : offsetMmY * mmToDoc;
  const cadVpH = options.scale !== undefined ? vbH * scaleY : viewportHeightMm * mmToDoc;

  const toCad = (p: Point2D, m: Matrix2D): Point2D => {
    const tp = matApply(m, p);
    const sx = (tp.x - vbMinX) * scaleX + cadOffsetX;
    // Flip Y cleanly around viewport (preserving aspect-ratio alignment offset in CAD Y-up)
    const sy = cadVpH > 0 ? cadVpH - ((tp.y - vbMinY) * scaleY + cadOffsetY) : -tp.y * scaleY;
    return pt(sx, sy);
  };

  // Text properties are inherited from enclosing groups (`<g font-size="24">`), so the stack carries them.
  const stack: Array<{ tag: string; matrix: Matrix2D; layer: string; color: string; fontSize?: string; textAnchor?: string }> = [
    { tag: 'root', matrix: matIdentity(), layer: defaultLayer, color: 'BYLAYER' },
  ];
  let skipDepth = 0;

  let totalVertices = 0;
  const maxTotalVertices = 250_000;
  let entityTruncated = false;
  let vertexTruncated = false;
  const reserveBudget = (vertCost: number): boolean => {
    if (doc.entities.length >= maxEntities) {
      entityTruncated = true;
      return false;
    }
    if (totalVertices + vertCost > maxTotalVertices) {
      vertexTruncated = true;
      return false;
    }
    totalVertices += vertCost;
    return true;
  };
  let cursor = 0;
  const lenText = svgText.length;
  while (cursor < lenText) {
    const lt = svgText.indexOf('<', cursor);
    if (lt < 0) break;
    if (svgText.startsWith('<!--', lt)) {
      const endC = svgText.indexOf('-->', lt + 4);
      cursor = endC < 0 ? lenText : endC + 3;
      continue;
    }
    if (svgText.startsWith('<?', lt) || svgText.startsWith('<!', lt)) {
      const endP = svgText.indexOf('>', lt + 2);
      cursor = endP < 0 ? lenText : endP + 1;
      continue;
    }
    const gt = svgText.indexOf('>', lt + 1);
    if (gt < 0) break;
    cursor = gt + 1;

    const inside = svgText.slice(lt + 1, gt).trim();
    if (!inside) continue;
    const isClose = inside.startsWith('/');
    const selfClosing = inside.endsWith('/');
    const body = inside.slice(isClose ? 1 : 0, selfClosing ? -1 : undefined).trim();
    const spaceIdx = body.search(/\s/);
    const tag = (spaceIdx < 0 ? body : body.slice(0, spaceIdx)).toLowerCase();
    const attrStr = spaceIdx < 0 ? '' : body.slice(spaceIdx + 1);

    if (isClose) {
      if (SKIP_CONTAINER_TAGS.has(tag)) {
        skipDepth = Math.max(0, skipDepth - 1);
      } else if (stack.length > 1 && stack[stack.length - 1].tag === tag) {
        stack.pop();
      }
      continue;
    }

    if (SKIP_CONTAINER_TAGS.has(tag)) {
      if (!selfClosing) skipDepth++;
      continue;
    }
    if (skipDepth > 0) continue;

    const attrs = parseAttrs(attrStr);
    const style = parseInlineStyle(attrs.style);
    const parent = stack[stack.length - 1];
    const localMat = parseSvgTransform(attrs.transform);
    const mat = matMultiply(parent.matrix, localMat);
    const layer =
      tag === 'g' && (attrs['inkscape:label'] || attrs.id)
        ? ensureLayer(attrs['inkscape:label'] || attrs.id)
        : parent.layer;
    const resolvedColor =
      sanitizeColor(style.stroke) ??
      sanitizeColor(attrs.stroke) ??
      sanitizeColor(style.fill) ??
      sanitizeColor(attrs.fill) ??
      parent.color;

    if (!selfClosing && (tag === 'g' || tag === 'svg' || tag === 'a')) {
      if (stack.length < 64) {
        stack.push({
          tag,
          matrix: mat,
          layer,
          color: resolvedColor,
          fontSize: style['font-size'] ?? attrs['font-size'] ?? parent.fontSize,
          textAnchor: style['text-anchor'] ?? attrs['text-anchor'] ?? parent.textAnchor,
        });
      }
    }

    const props = {
      id: createId(),
      layer,
      color: resolvedColor,
      linetype: 'CONTINUOUS' as const,
      lineweight: -1,
      ltscale: 1,
      visible: true,
    };

    if (tag === 'line') {
      if (!reserveBudget(2)) break;
      const p1 = toCad(pt(parseUserCoord(attrs.x1, dpi), parseUserCoord(attrs.y1, dpi)), mat);
      const p2 = toCad(pt(parseUserCoord(attrs.x2, dpi), parseUserCoord(attrs.y2, dpi)), mat);
      doc.entities.push({ ...props, type: 'line', p1, p2 });
    } else if (tag === 'rect') {
      const x = parseUserCoord(attrs.x, dpi), y = parseUserCoord(attrs.y, dpi);
      const w = parseUserCoord(attrs.width, dpi), h = parseUserCoord(attrs.height, dpi);
      if (w > 0 && h > 0) {
        if (!reserveBudget(4)) break;
        const verts: PolylineVertex[] = [
          toCad(pt(x, y), mat),
          toCad(pt(x + w, y), mat),
          toCad(pt(x + w, y + h), mat),
          toCad(pt(x, y + h), mat),
        ];
        doc.entities.push({ ...props, type: 'polyline', vertices: verts, closed: true });
      }
    } else if (tag === 'circle' || tag === 'ellipse') {
      const cx = parseUserCoord(attrs.cx, dpi), cy = parseUserCoord(attrs.cy, dpi);
      const rx0 = tag === 'circle' ? parseUserCoord(attrs.r, dpi) : parseUserCoord(attrs.rx, dpi);
      const ry0 = tag === 'circle' ? rx0 : parseUserCoord(attrs.ry, dpi);
      if (rx0 > 0 && ry0 > 0) {
        const c = toCad(pt(cx, cy), mat);
        const rimX = toCad(pt(cx + rx0, cy), mat);
        const rimY = toCad(pt(cx, cy + ry0), mat);
        const ux = rimX.x - c.x, uy = rimX.y - c.y;
        const vx = rimY.x - c.x, vy = rimY.y - c.y;
        const rx = Math.hypot(ux, uy), ry = Math.hypot(vx, vy);
        const dotUV = ux * vx + uy * vy;
        if (Math.abs(dotUV) > 1e-4 * rx * ry) {
          if (!reserveBudget(36)) break;
          // Sheared ellipse -> tessellate cleanly to closed polyline
          const pts: PolylineVertex[] = Array.from({ length: 36 }, (_, k) => {
            const a = (k * Math.PI * 2) / 36;
            return toCad(pt(cx + rx0 * Math.cos(a), cy + ry0 * Math.sin(a)), mat);
          });
          doc.entities.push({ ...props, type: 'polyline', vertices: pts, closed: true });
        } else if (Math.abs(rx - ry) < 1e-4) {
          if (!reserveBudget(1)) break;
          doc.entities.push({ ...props, type: 'circle', center: c, radius: rx });
        } else {
          if (!reserveBudget(1)) break;
          doc.entities.push({ ...props, type: 'ellipse', center: c, rx, ry, rotation: Math.atan2(uy, ux) });
        }
      }
    } else if (tag === 'polyline' || tag === 'polygon') {
      if (doc.entities.length >= maxEntities) {
        entityTruncated = true;
        break;
      }
      const nums = (attrs.points ?? '').trim().split(/[\s,]+/).map(Number).filter(Number.isFinite);
      const verts: PolylineVertex[] = [];
      let polyTruncated = false;
      for (let i = 0; i + 1 < nums.length; i += 2) {
        if (totalVertices + verts.length >= maxTotalVertices) {
          polyTruncated = true;
          vertexTruncated = true;
          break;
        }
        verts.push(toCad(pt(nums[i], nums[i + 1]), mat));
      }
      if (verts.length >= 2) {
        totalVertices += verts.length;
        // Never invent a fake closing chord on a truncated <polygon>: emit truncated polygons open!
        doc.entities.push({ ...props, type: 'polyline', vertices: verts, closed: tag === 'polygon' && !polyTruncated });
      }
      if (vertexTruncated) break;
    } else if (tag === 'path' && attrs.d) {
      if (doc.entities.length >= maxEntities) {
        entityTruncated = true;
        break;
      }
      const remainingVerts = Math.max(0, maxTotalVertices - totalVertices);
      if (remainingVerts < 2) {
        vertexTruncated = true;
        break;
      }
      const parsedPath = parseSvgPath(attrs.d, curveSteps, remainingVerts);
      if (parsedPath.truncated) {
        vertexTruncated = true;
        const msg = 'SVG <path> was truncated after hitting command/vertex safety limit.';
        if (!warnings.includes(msg)) warnings.push(msg);
      }
      for (const sp of parsedPath.subpaths) {
        if (!reserveBudget(sp.points.length)) break;
        const verts = sp.points.map((p) => toCad(p, mat));
        if (verts.length === 2 && !sp.closed) {
          doc.entities.push({ ...props, id: createId(), type: 'line', p1: verts[0], p2: verts[1] });
        } else if (verts.length >= 2) {
          doc.entities.push({ ...props, id: createId(), type: 'polyline', vertices: verts, closed: sp.closed });
        }
      }
      if (entityTruncated || vertexTruncated) break;
    } else if (tag === 'text' && !selfClosing) {
      const closeIdx = svgText.indexOf('</text>', cursor);
      if (closeIdx > cursor) {
        const rawFs = parseUserCoord(style['font-size'] ?? attrs['font-size'] ?? parent.fontSize, dpi) || 12;
        const anchor = style['text-anchor'] ?? attrs['text-anchor'] ?? parent.textAnchor;
        const lines = svgTextLines(svgText.slice(cursor, closeIdx), firstCoord(attrs.x, dpi), firstCoord(attrs.y, dpi), rawFs, dpi);
        cursor = closeIdx + 7;
        for (const line of lines) {
          if (!reserveBudget(1)) break;
          const pos = toCad(pt(line.x, line.y), mat);
          const pRight = toCad(pt(line.x + 10, line.y), mat);
          const rot = Math.atan2(pRight.y - pos.y, pRight.x - pos.x);
          const fontSize = Math.max(0.5, rawFs * Math.abs(scaleY));
          doc.entities.push({
            ...props,
            id: createId(),
            type: 'text',
            position: pos,
            text: line.text,
            height: fontSize,
            rotation: rot,
            align: anchor === 'middle' ? 'center' : anchor === 'end' ? 'right' : 'left',
          });
        }
      }
    } else if (tag === 'use' || tag === 'image' || tag === 'foreignobject' || tag === 'textpath') {
      const msg = `Unsupported SVG element <${tag}> skipped during import.`;
      if (!warnings.includes(msg)) warnings.push(msg);
    }
  }

  if (entityTruncated || doc.entities.length >= maxEntities) {
    warnings.push(`SVG import reached entity cap (${maxEntities}); remaining elements were truncated.`);
  }
  if (vertexTruncated) {
    const msg = `SVG import reached vertex safety cap (${maxTotalVertices}); remaining geometry was truncated.`;
    if (!warnings.includes(msg)) warnings.push(msg);
  }

  return { doc, entityCount: doc.entities.length, layersCreated, warnings };
}
