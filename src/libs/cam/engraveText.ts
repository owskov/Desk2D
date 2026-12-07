/**
 * DXF engraving text engine (feature group `dxf_engrave_filename`).
 *
 * Puts the file name (or any template / free text) into a part drawing as single-line stroke text
 * on a dedicated engraving layer / pen number (ACI colour), placed automatically INSIDE the part's
 * outer contour with a clearance margin to every edge and hole. Pure TypeScript, no dependencies.
 *
 * Pipeline per file:  `renderEngraveTemplate` → `planEngraving` (placement search) → `applyEngravePlan`.
 * All profile lengths are in millimetres and converted to the drawing's units per file, so a batch
 * of mixed mm / inch drawings gets physically identical text.
 */
import type { Point2D } from '@geom/index';
import { pt } from '@geom/index';
import type { CurvePrimitive } from '@geom/types';
import {
  aciToHex,
  createId,
  entityToPrimitives,
  isEntityVisible,
  type CadDocument,
  type CadEntity,
  type CadUnit,
  type Layer,
  type PolylineEntity,
  type TextEntity,
  type TextStyle,
} from '@core/index';
import { getBuiltInStrokeFont, layoutStrokeTextSegments, type StrokeFontFamily } from '@core/v4StrokeFonts';
import { extractNestableParts } from './nestingEngine';

// ───────────────────────────────────────────── Profile ─────────────────────────────────────────────

export type EngraveOutputMode = 'text' | 'polylines';
export type EngraveAlign = 'left' | 'center' | 'right';

export interface EngraveProfile {
  /** Display name of the saved preset. */
  name: string;
  /** Engraving layer name (kept separate from the cutting layer). */
  layer: string;
  /** Pen number = AutoCAD Colour Index 1..255 written to the layer and each engraving entity. */
  aci: number;
  /** Single-line stroke font (laser/CNC engraves the centre line, no outline text). */
  font: StrokeFontFamily;
  /** Preferred cap height in mm. */
  textHeightMm: number;
  /** Smallest acceptable cap height in mm when shrinking to fit. */
  minTextHeightMm: number;
  /** Optional max text block width in mm (0 = only limited by the part). */
  maxWidthMm: number;
  /** Clearance in mm from the text block to every edge and hole. */
  marginMm: number;
  /** `'auto'` tries horizontal, vertical and the part's long-edge direction; a number fixes the angle in degrees. */
  rotation: 'auto' | number;
  /** Horizontal alignment of the two lines inside the text block. */
  align: EngraveAlign;
  /** Template for the main line, e.g. `{base}`. */
  template: string;
  /** Template for the optional second (sub) line; empty = no sub line unless a file gives free text. */
  subTemplate: string;
  /** Sub line height as a fraction of the main line height. */
  subLineRatio: number;
  /** `'text'` writes TEXT entities with a stroke-font style; `'polylines'` explodes them for machines that ignore TEXT. */
  output: EngraveOutputMode;
  /** Remove existing objects on the engraving layer before adding the new text (re-run safe). */
  replaceExisting: boolean;
  /**
   * Layers (comma separated) whose closed shapes are only reference frames, never cut-outs — the batch-wide form
   * of a row's "Only a frame" confirmation. Empty = every such shape is a cut-out until a row confirms it.
   */
  frameLayers: string;
}

export const DEFAULT_ENGRAVE_PROFILE: Readonly<EngraveProfile> = Object.freeze({
  name: 'Laser engrave',
  layer: 'ENGRAVE',
  aci: 5,
  font: 'simplex',
  textHeightMm: 5,
  minTextHeightMm: 2,
  maxWidthMm: 0,
  marginMm: 2,
  rotation: 'auto',
  align: 'center',
  template: '{base}',
  subTemplate: '',
  subLineRatio: 0.7,
  output: 'text',
  replaceExisting: true,
  frameLayers: '',
});

const FONTS: readonly StrokeFontFamily[] = ['simplex', 'romans', 'iso', 'gothic'];

function num(v: unknown, fallback: number, min: number, max: number): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/** Validate / clamp an untrusted (e.g. localStorage) profile into a safe `EngraveProfile`. */
export function sanitizeEngraveProfile(raw: unknown): EngraveProfile {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const d = DEFAULT_ENGRAVE_PROFILE;
  const layer = typeof r.layer === 'string' && r.layer.trim() ? r.layer.trim().slice(0, 64) : d.layer;
  const textHeightMm = num(r.textHeightMm, d.textHeightMm, 0.1, 1000);
  const rot = r.rotation === 'auto' ? 'auto' : num(r.rotation, NaN, -360, 360);
  return {
    name: typeof r.name === 'string' && r.name.trim() ? r.name.trim().slice(0, 64) : d.name,
    layer: layer.replace(/[<>/\\":;?*|=`]/g, '_'),
    aci: Math.round(num(r.aci, d.aci, 1, 255)),
    font: FONTS.includes(r.font as StrokeFontFamily) ? (r.font as StrokeFontFamily) : d.font,
    textHeightMm,
    // Kept independent of the height (planning uses min(height, minHeight)), so editing one never rewrites the other.
    minTextHeightMm: num(r.minTextHeightMm, d.minTextHeightMm, 0.05, 1000),
    maxWidthMm: num(r.maxWidthMm, d.maxWidthMm, 0, 100000),
    marginMm: num(r.marginMm, d.marginMm, 0, 1000),
    rotation: Number.isFinite(rot as number) || rot === 'auto' ? (rot as 'auto' | number) : d.rotation,
    align: r.align === 'left' || r.align === 'right' || r.align === 'center' ? r.align : d.align,
    template: typeof r.template === 'string' ? r.template.slice(0, 500) : d.template,
    subTemplate: typeof r.subTemplate === 'string' ? r.subTemplate.slice(0, 500) : d.subTemplate,
    subLineRatio: num(r.subLineRatio, d.subLineRatio, 0.2, 1.5),
    output: r.output === 'polylines' ? 'polylines' : 'text',
    replaceExisting: typeof r.replaceExisting === 'boolean' ? r.replaceExisting : d.replaceExisting,
    frameLayers:
      typeof r.frameLayers === 'string'
        ? r.frameLayers
            .split(',')
            .map((s) => s.trim().replace(/[<>/\\":;?*|=`]/g, '_'))
            .filter(Boolean)
            .join(', ')
            .slice(0, 300)
        : d.frameLayers,
  };
}

// ───────────────────────────────────────────── Templates ─────────────────────────────────────────────

export interface EngraveTemplateContext {
  /** Original file name including extension, e.g. `PART-0042_rev-B.dxf`. */
  fileName: string;
  /** 1-based sequence number of the file in the batch. */
  index: number;
  /** Date used for `{date}` (defaults to now). */
  date?: Date;
}

export const ENGRAVE_TEMPLATE_TOKENS: ReadonlyArray<{ token: string; help: string }> = [
  { token: '{base}', help: 'File name without extension' },
  { token: '{name}', help: 'File name with extension' },
  { token: '{name-without-ext}', help: 'Same as {base}' },
  { token: '{ext}', help: 'Extension without dot (DXF)' },
  { token: '{n}', help: 'Running number: added files are 1…N in the order added (the open drawing is also 1, it is not part of the batch); {n:3} pads to 001' },
  { token: '{date}', help: 'Date YYYY-MM-DD; {date:YYMMDD} custom' },
  { token: '{part:_:1}', help: 'Part 1 of the name split by "_" (-1 = last)' },
  { token: '{re:\\d+}', help: 'First regex match (or first capture group)' },
  { token: '{base|upper}', help: 'Filters: |upper |lower |trim' },
];

function splitName(fileName: string): { base: string; ext: string } {
  const clean = fileName.replace(/^.*[\\/]/, '');
  const dot = clean.lastIndexOf('.');
  if (dot <= 0) return { base: clean, ext: '' };
  return { base: clean.slice(0, dot), ext: clean.slice(dot + 1) };
}

function formatDate(d: Date, fmt: string): string {
  const yyyy = String(d.getFullYear());
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return fmt.replace(/YYYY/g, yyyy).replace(/YY/g, yyyy.slice(2)).replace(/MM/g, mm).replace(/DD/g, dd);
}

/** Error found while rendering a template (unknown token, bad regex …). */
export interface EngraveTemplateResult {
  text: string;
  errors: string[];
}

function evalToken(body: string, ctx: EngraveTemplateContext, errors: string[]): string {
  const { base, ext } = splitName(ctx.fileName);
  // Filters are separated by `|` but a regex body may contain `|`, so only peel known filter names off the end.
  const filters: string[] = [];
  let core = body;
  for (;;) {
    const m = /\|(upper|lower|trim)$/i.exec(core);
    if (!m) break;
    filters.unshift(m[1].toLowerCase());
    core = core.slice(0, m.index);
  }
  let out: string;
  if (core === 'name') out = splitName(ctx.fileName).base + (ext ? `.${ext}` : '');
  else if (core === 'base' || core === 'name-without-ext') out = base;
  else if (core === 'ext') out = ext.toUpperCase();
  else if (core === 'n' || core.startsWith('n:')) {
    const pad = core.startsWith('n:') ? Math.max(0, Math.min(9, Number(core.slice(2)) || 0)) : 0;
    out = String(ctx.index).padStart(pad, '0');
  } else if (core === 'date' || core.startsWith('date:')) {
    out = formatDate(ctx.date ?? new Date(), core.startsWith('date:') ? core.slice(5) : 'YYYY-MM-DD');
  } else if (core.startsWith('part:')) {
    // {part:SEP:IDX} — SEP may itself be ':' only via the escape `\:`; IDX is 1-based, negative from the end.
    const rest = core.slice(5);
    const lastColon = rest.lastIndexOf(':');
    const sep = (lastColon > 0 ? rest.slice(0, lastColon) : rest).replace(/\\:/g, ':');
    const idx = lastColon > 0 ? Number(rest.slice(lastColon + 1)) : 1;
    const parts = sep ? base.split(sep) : [base];
    const i = idx < 0 ? parts.length + idx : idx - 1;
    if (!Number.isInteger(idx) || idx === 0) {
      errors.push(`{${body}}: part index must be 1, 2, … or -1 for the last part`);
      out = '';
    } else out = parts[i] ?? '';
  } else if (core.startsWith('re:')) {
    try {
      const m = new RegExp(core.slice(3)).exec(base);
      out = m ? (m.length > 1 && m[1] !== undefined ? m[1] : m[0]) : '';
    } catch {
      errors.push(`{${body}}: invalid regular expression`);
      out = '';
    }
  } else {
    errors.push(`Unknown token {${body}}`);
    return `{${body}}`;
  }
  for (const f of filters) {
    if (f === 'upper') out = out.toUpperCase();
    else if (f === 'lower') out = out.toLowerCase();
    else if (f === 'trim') out = out.trim();
  }
  return out;
}

/** Expand a template such as `{part:_:1} {n:3}` for one file. Brace depth is tracked so regex quantifiers like `{3}` work. */
export function renderEngraveTemplateDetailed(template: string, ctx: EngraveTemplateContext): EngraveTemplateResult {
  const errors: string[] = [];
  let out = '';
  let i = 0;
  while (i < template.length) {
    const ch = template[i];
    if (ch !== '{') {
      out += ch;
      i++;
      continue;
    }
    let depth = 0;
    let j = i;
    for (; j < template.length; j++) {
      if (template[j] === '\\') {
        j++;
        continue;
      }
      if (template[j] === '{') depth++;
      else if (template[j] === '}') {
        depth--;
        if (depth === 0) break;
      }
    }
    if (j >= template.length) {
      errors.push('Unclosed "{" in template');
      out += template.slice(i);
      break;
    }
    out += evalToken(template.slice(i + 1, j), ctx, errors);
    i = j + 1;
  }
  return { text: out.replace(/\s+/g, ' ').trim(), errors };
}

export function renderEngraveTemplate(template: string, ctx: EngraveTemplateContext): string {
  return renderEngraveTemplateDetailed(template, ctx).text;
}

/** Characters the chosen stroke font cannot draw (they would silently disappear on the machine). */
export function findUnsupportedEngraveChars(text: string, font: StrokeFontFamily): string[] {
  const glyphs = getBuiltInStrokeFont(font).glyphs;
  const bad = new Set<string>();
  for (const ch of text) {
    if (ch === ' ' || ch === '\n') continue;
    if (!glyphs[ch] && !glyphs[ch.toUpperCase()]) bad.add(ch);
  }
  return [...bad];
}

/** True when the stroke font has real lower-case glyphs (the built-in fonts are capitals-only). */
export function engraveFontHasLowercase(font: StrokeFontFamily): boolean {
  const g = getBuiltInStrokeFont(font).glyphs;
  return Boolean(g.a && g.z);
}

/**
 * Normalise text to what the machine will actually engrave: capitals-only fonts draw `a` as `A`, so the
 * preview, list and DXF all show upper case instead of silently differing from the TEXT string.
 */
export function normalizeEngraveText(text: string, font: StrokeFontFamily): string {
  return engraveFontHasLowercase(font) ? text : text.toUpperCase();
}

// ───────────────────────────────────────────── Geometry helpers ─────────────────────────────────────────────

const UNIT_TO_MM: Record<CadUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 };

export function mmToDocUnits(doc: CadDocument, mm: number): number {
  return mm / (UNIT_TO_MM[doc.settings.units] ?? 1);
}

interface Seg {
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

function ringSegs(ring: readonly Point2D[], out: Seg[]): void {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (a.x === b.x && a.y === b.y) continue;
    out.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y });
  }
}

function pointInRing(x: number, y: number, ring: readonly Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function distPointSeg(px: number, py: number, s: Seg): number {
  const dx = s.bx - s.ax;
  const dy = s.by - s.ay;
  const l2 = dx * dx + dy * dy;
  let t = l2 > 0 ? ((px - s.ax) * dx + (py - s.ay) * dy) / l2 : 0;
  t = t < 0 ? 0 : t > 1 ? 1 : t;
  const qx = s.ax + t * dx - px;
  const qy = s.ay + t * dy - py;
  return Math.sqrt(qx * qx + qy * qy);
}

/**
 * Distance from an axis-aligned box [-hw,hw]×[-hh,hh] to a segment given in the box frame.
 * Returns -1 when the segment touches or crosses the box, so even a 0 mm margin rejects overlaps.
 */
function distBoxSeg(hw: number, hh: number, ax: number, ay: number, bx: number, by: number): number {
  // Liang–Barsky clip: does the segment enter the box?
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dy = by - ay;
  const p = [-dx, dx, -dy, dy];
  const q = [ax + hw, hw - ax, ay + hh, hh - ay];
  let hit = true;
  for (let k = 0; k < 4; k++) {
    if (p[k] === 0) {
      if (q[k] < 0) {
        hit = false;
        break;
      }
    } else {
      const r = q[k] / p[k];
      if (p[k] < 0) {
        if (r > t1) {
          hit = false;
          break;
        }
        if (r > t0) t0 = r;
      } else {
        if (r < t0) {
          hit = false;
          break;
        }
        if (r < t1) t1 = r;
      }
    }
  }
  if (hit) return -1;
  const boxPt = (x: number, y: number) => {
    const ex = Math.max(Math.abs(x) - hw, 0);
    const ey = Math.max(Math.abs(y) - hh, 0);
    return Math.sqrt(ex * ex + ey * ey);
  };
  const s: Seg = { ax, ay, bx, by };
  return Math.min(
    boxPt(ax, ay),
    boxPt(bx, by),
    distPointSeg(-hw, -hh, s),
    distPointSeg(hw, -hh, s),
    distPointSeg(hw, hh, s),
    distPointSeg(-hw, hh, s),
  );
}

/**
 * Flatten a primitive into segments. Arcs/circles are sampled so the chord never deviates more than `tol`
 * from the true curve (clearances to round holes are measured against the real circle, not a coarse polygon).
 */
function primitiveSegs(p: CurvePrimitive, out: Seg[], tol = 0): void {
  if (p.kind === 'segment') {
    out.push({ ax: p.p1.x, ay: p.p1.y, bx: p.p2.x, by: p.p2.y });
    return;
  }
  if (p.kind === 'circle' || p.kind === 'arc') {
    let a0 = p.kind === 'arc' ? p.startAngle : 0;
    let sweep = Math.PI * 2;
    if (p.kind === 'arc') {
      const s = p.clockwise ? p.endAngle : p.startAngle;
      const e = p.clockwise ? p.startAngle : p.endAngle;
      a0 = s;
      sweep = e - s;
      while (sweep <= 0) sweep += Math.PI * 2;
    }
    const maxStep = tol > 0 && p.radius > tol ? 2 * Math.acos(1 - tol / p.radius) : (Math.PI * 2) / 48;
    const n = Math.min(1440, Math.max(8, Math.ceil(sweep / maxStep)));
    let px = p.center.x + p.radius * Math.cos(a0);
    let py = p.center.y + p.radius * Math.sin(a0);
    for (let i = 1; i <= n; i++) {
      const a = a0 + (sweep * i) / n;
      const qx = p.center.x + p.radius * Math.cos(a);
      const qy = p.center.y + p.radius * Math.sin(a);
      out.push({ ax: px, ay: py, bx: qx, by: qy });
      px = qx;
      py = qy;
    }
  }
}

// ───────────────────────────────────────────── Text block layout ─────────────────────────────────────────────

interface BlockLayout {
  /** Local strokes (block centred on 0,0, unrotated). */
  strokes: Point2D[][];
  width: number;
  height: number;
  /** Local baseline anchors of the main and sub lines (block centred on 0,0). */
  mainAnchor: Point2D;
  subAnchor: Point2D | null;
}

function layoutBlock(
  text: string,
  subText: string,
  h: number,
  subRatio: number,
  font: StrokeFontFamily,
  align: EngraveAlign,
  shxPad = false,
): BlockLayout {
  const subH = h * subRatio;
  const gap = h * 0.45;
  const main = text ? layoutStrokeTextSegments(text, pt(0, 0), h, 0, font, 1, align) : [];
  const subBase = -(gap + subH);
  const sub = subText ? layoutStrokeTextSegments(subText, pt(0, subBase), subH, 0, font, 1, align) : [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of [...main, ...sub]) {
    for (const p of s) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  if (shxPad && Number.isFinite(minX)) {
    // TEXT output is drawn by the reader's real SHX font: brackets reach about 0.3 × height below the baseline and
    // a little above the caps there, commas/semicolons hang below it, while the built-in glyphs stay on the line.
    // Reserve that room so a green "Fits" also holds for the SHX rendering.
    const BRACKET = /[(){}[\]]/;
    const TAIL = /[,;]/;
    if (BRACKET.test(text) || TAIL.test(text)) minY = Math.min(minY, -0.3 * h);
    if (BRACKET.test(text)) maxY = Math.max(maxY, 1.15 * h);
    if (subText && (BRACKET.test(subText) || TAIL.test(subText))) minY = Math.min(minY, subBase - 0.3 * subH);
  }
  if (!Number.isFinite(minX)) {
    // Nothing drawable: keep a small box so placement still reports something meaningful.
    minX = 0;
    maxX = h;
    minY = 0;
    maxY = h;
  }
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const shift = (pts: Point2D[][]) => pts.map((s) => s.map((p) => pt(p.x - cx, p.y - cy)));
  return {
    strokes: shift([...main, ...sub]),
    width: maxX - minX,
    height: maxY - minY,
    mainAnchor: pt(-cx, -cy),
    subAnchor: subText ? pt(-cx, subBase - cy) : null,
  };
}

// ───────────────────────────────────────────── Planning ─────────────────────────────────────────────

export type EngraveStatus =
  /** Fits at the preferred height. */
  | 'ok'
  /** Fits after shrinking towards the minimum height. */
  | 'scaled'
  /** User-placed position (fits). */
  | 'manual'
  /** Does not fit inside the part even at the minimum height — placed at the best spot, needs attention. */
  | 'no-fit'
  /** No closed outer contour found — text placed at the drawing centre, needs attention. */
  | 'no-contour'
  /** Nothing to engrave (empty text). */
  | 'empty'
  /** The text has characters the stroke font cannot draw — blocked until the text is fixed. */
  | 'unsupported'
  /** The engraving layer already holds the part's cut contour — blocked until another layer is chosen. */
  | 'layer-conflict'
  /** The template has a syntax error (unknown token, bad regex …) — blocked so no file gets half a text. */
  | 'template-error';

export interface EngraveFileInput {
  fileName: string;
  /** 1-based position in the batch. */
  index: number;
  /** Free text that replaces the template result for this file. */
  textOverride?: string;
  /** Free text for the sub line of this file (replaces the sub template). */
  subTextOverride?: string;
  /**
   * Manual placement on canvas: centre of the text block (drawing units), rotation in degrees and the
   * optional main-line height (drawing units) the user saw while placing; it may still shrink towards
   * the minimum height at that fixed spot.
   */
  manual?: { center: Point2D; rotationDeg: number; height?: number };
  /**
   * Noun-first: these entities choose which part gets the text (the part whose contour/holes they belong
   * to). Holes and other geometry of the drawing are still respected as obstacles.
   */
  entityIds?: readonly string[];
  /**
   * The user confirmed that the closed shapes on the engraving layer (marking dots, logos, closed glyphs) are
   * not cut geometry: keep them (the text avoids them) and engrave instead of blocking with a layer clash.
   */
  marksOk?: EngraveMarksConfirmation;
  /** The user confirmed that this one closed shape (layer + its objects) is only a reference frame, not a cut-out. */
  frameOk?: EngraveMarksConfirmation;
  /** Engraving just added to this drawing by this row (Replace off): not an obstacle for the row's own re-check. */
  ownIds?: readonly string[];
}

/** A row's "these are marks, not cuts" confirmation: valid only for this layer and exactly these shapes. */
export interface EngraveMarksConfirmation {
  layer: string;
  ids: readonly string[];
}

export interface EngravePlan {
  fileName: string;
  text: string;
  subText: string;
  status: EngraveStatus;
  /** True when the plan can be written without the user looking at it. */
  fits: boolean;
  warnings: string[];
  /** Text block centre (drawing units). */
  center: Point2D;
  rotationDeg: number;
  /** Main line cap height in drawing units. */
  height: number;
  subHeight: number;
  /** Rotated text-block rectangle in world coordinates (preview / ghost). */
  box: Point2D[];
  /** Single-line strokes in world coordinates (preview / polyline output). */
  strokes: Point2D[][];
  /** Smallest clearance from the block to any edge/hole (drawing units); negative = overlaps. */
  clearance: number;
  /** Outer contour used for placement (world), if any. */
  outer: Point2D[] | null;
  holeCount: number;
  units: CadUnit;
  /** Baseline anchors used for TEXT output. */
  mainAnchor: Point2D;
  subAnchor: Point2D | null;
  /** Old engraving inside this part that `applyEngravePlan` removes (replace mode). */
  removeIds: string[];
  /** Closed shapes on the engraving layer that cause (or, when confirmed, would cause) a layer clash. */
  conflictIds: string[];
  /** The clash may be confirmed as marks: every shape lies strictly inside a cut outline (never an outline itself). */
  conflictConfirmable: boolean;
  /** A valid marks confirmation is in effect for this row. */
  marksConfirmed: boolean;
  /** Set when the text only fits inside a "cut-out or frame?" shape on this layer (confirm it is only a frame). */
  frameLayer?: string;
  /** The objects of that shape (what a row confirmation is bound to). */
  frameIds?: string[];
}

export interface EngravePlanOptions {
  date?: Date;
}

interface Region {
  outer: Point2D[] | null;
  holes: Point2D[][];
  segs: Seg[];
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
  partCount: number;
  longEdgeDeg: number | null;
  /** Old engraving inside the chosen part (removed on apply in replace mode). */
  removeIds: string[];
  /** The part's cut contour is on the engraving layer. */
  layerConflict: boolean;
  /** Strokes on the engraving layer inside the part that look like engraving but are not proven text (kept). */
  keptLookalikes: number;
  /** Large closed rings (in `holes`) that may be a cut-out or only a reference frame. */
  ambiguous: Array<{ ring: Point2D[]; layer: string; ids: string[] }>;
  /** Closed shapes on the engraving layer (or inside blocks) and a short description of each kind. */
  conflictIds: string[];
  conflictKinds: string[];
  conflictConfirmable: boolean;
  marksConfirmed: boolean;
  /** A confirmation was given but no longer matches (layer or shapes changed). */
  marksStale: boolean;
}

const ENGRAVE_STYLE_PREFIX = 'ENGRAVE_';

function isEngraveEntity(e: CadEntity, layer: string): boolean {
  return e.layer.toUpperCase() === layer.toUpperCase();
}

type ExtractedPart = ReturnType<typeof extractNestableParts>['parts'][number];

// Documents and entities are immutable snapshots, so extraction / flattening is memoised per object. The canvas
// ghost re-plans on every mouse move; without this a full nested sheet would be re-extracted each time.
const partsCache = new WeakMap<CadDocument, Map<string, ExtractedPart[]>>();
const segsCache = new WeakMap<CadEntity, { doc: CadDocument; byTol: Map<number, Seg[]> }>();

/**
 * Closed parts built from `ids`. `cutOnly` skips the nesting's non-cutting layer names (TEXT, NOTES, …) — right for
 * picking the plate, wrong for the engraving-layer checks: a hole on a layer named TEXT is still a hole.
 */
function safeParts(doc: CadDocument, ids: string[], cutOnly = true): ExtractedPart[] {
  if (ids.length === 0) return [];
  const key = `${cutOnly ? 'c' : 'a'}${ids.join('')}`;
  let perDoc = partsCache.get(doc);
  if (!perDoc) {
    perDoc = new Map();
    partsCache.set(doc, perDoc);
  }
  const hit = perDoc.get(key);
  if (hit) return hit;
  let parts: ExtractedPart[];
  try {
    parts = extractNestableParts(doc, ids, { excludeNonCuttingLayers: cutOnly }).parts;
  } catch {
    parts = [];
  }
  if (perDoc.size > 8) perDoc.clear();
  perDoc.set(key, parts);
  return parts;
}

function largest(parts: readonly ExtractedPart[]): ExtractedPart | null {
  return parts.reduce<ExtractedPart | null>((acc, p) => (acc === null || p.grossArea > acc.grossArea ? p : acc), null);
}

/**
 * Single-line strokes of a TEXT / MTEXT entity (curve primitives have none), drawn with its stroke-font style
 * (simplex otherwise). Used so existing text shows in previews and is avoided as an obstacle.
 */
export function textEntityStrokes(e: CadEntity, doc: CadDocument): Point2D[][] {
  if (e.type !== 'text' && e.type !== 'mtext') return [];
  const style = e.styleName ? doc.textStyles?.find((st) => st.name.toUpperCase() === e.styleName!.toUpperCase()) : undefined;
  const font: StrokeFontFamily = style?.strokeFont && style.strokeFont !== 'none' ? style.strokeFont : 'simplex';
  const lines =
    e.type === 'mtext'
      ? e.text
          .replace(/\\P/g, '\n')
          .replace(/\\[A-Za-z][^;\\]*;/g, '')
          .replace(/[{}]/g, '')
          .split('\n')
      : [e.text];
  const out: Point2D[][] = [];
  const spacing = e.type === 'mtext' ? e.height * 1.6 * (e.lineSpacing || 1) : 0;
  lines.forEach((line, i) => {
    if (!line) return;
    const off = i * spacing;
    const pos = pt(e.position.x + Math.sin(e.rotation) * off, e.position.y - Math.cos(e.rotation) * off);
    const align = e.type === 'text' && (e.align === 'center' || e.align === 'right') ? e.align : 'left';
    const wf = e.type === 'text' && e.widthFactor ? e.widthFactor : 1;
    const glyphs = getBuiltInStrokeFont(font).glyphs;
    const missing = [...line].some((ch) => ch !== ' ' && !glyphs[ch] && !glyphs[ch.toUpperCase()]);
    if (!missing) {
      for (const st of layoutStrokeTextSegments(line, pos, e.height, e.rotation, font, wf, align)) out.push(st);
      return;
    }
    // Characters the stroke font cannot draw (e.g. "!" in a TTF text) still take space on the plate: draw what we
    // can and a frame over the whole line so previews show it and placement keeps clear of it.
    const known = [...line].map((ch) => (ch === ' ' || glyphs[ch] || glyphs[ch.toUpperCase()] ? ch : ' ')).join('');
    for (const st of layoutStrokeTextSegments(known, pos, e.height, e.rotation, font, wf, align)) out.push(st);
    const full = layoutStrokeTextSegments(line.replace(/[^ ]/g, 'H'), pos, e.height, e.rotation, font, wf, align);
    const c = Math.cos(e.rotation);
    const s = Math.sin(e.rotation);
    let u0 = Infinity;
    let u1 = -Infinity;
    let v0 = Infinity;
    let v1 = -Infinity;
    for (const st of full) {
      for (const q of st) {
        const dx = q.x - pos.x;
        const dy = q.y - pos.y;
        const u = dx * c + dy * s;
        const v = -dx * s + dy * c;
        u0 = Math.min(u0, u);
        u1 = Math.max(u1, u);
        v0 = Math.min(v0, v);
        v1 = Math.max(v1, v);
      }
    }
    if (!Number.isFinite(u0)) return;
    const at = (u: number, v: number) => pt(pos.x + u * c - v * s, pos.y + u * s + v * c);
    out.push([at(u0, v0), at(u1, v0), at(u1, v1), at(u0, v1), at(u0, v0)]);
  });
  return out;
}

function entitySegs(e: CadEntity, doc: CadDocument, tol = 0): Seg[] {
  let slot = segsCache.get(e);
  if (!slot || slot.doc !== doc) {
    slot = { doc, byTol: new Map() };
    segsCache.set(e, slot);
  }
  const hit = slot.byTol.get(tol);
  if (hit) return hit;
  const out: Seg[] = [];
  if (e.type === 'text' || e.type === 'mtext') {
    for (const st of textEntityStrokes(e, doc)) for (let i = 1; i < st.length; i++) out.push({ ax: st[i - 1].x, ay: st[i - 1].y, bx: st[i].x, by: st[i].y });
    slot.byTol.set(tol, out);
    return out;
  }
  let prims: CurvePrimitive[] = [];
  try {
    prims = entityToPrimitives(e, doc);
  } catch {
    prims = [];
  }
  for (const p of prims) primitiveSegs(p, out, tol);
  slot.byTol.set(tol, out);
  return out;
}


/** A representative point of an entity (text anchor or bbox centre of its geometry). */
function entityAnchor(e: CadEntity, doc: CadDocument): Point2D | null {
  const pos = (e as { position?: Point2D }).position;
  if ((e.type === 'text' || e.type === 'mtext') && pos) return pos;
  const segs = entitySegs(e, doc);
  if (segs.length === 0) return pos ?? null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const g of segs) {
    minX = Math.min(minX, g.ax, g.bx);
    maxX = Math.max(maxX, g.ax, g.bx);
    minY = Math.min(minY, g.ay, g.by);
    maxY = Math.max(maxY, g.ay, g.by);
  }
  return pt((minX + maxX) / 2, (minY + maxY) / 2);
}

// ── Recognising our own exploded engraving: a polyline is a font stroke when its shape (up to position, rotation and
// uniform scale) equals a glyph stroke of one of the built-in single-line fonts.
let glyphSigIndex: Map<number, number[][]> | null = null;

function strokeSignature(pts: readonly Point2D[]): number[] | null {
  const n = pts.length;
  if (n < 2) return null;
  let cx = 0;
  let cy = 0;
  for (const p of pts) {
    cx += p.x;
    cy += p.y;
  }
  cx /= n;
  cy /= n;
  const o = pts[0];
  const len = Math.hypot(cx - o.x, cy - o.y);
  if (len < 1e-12) return null;
  const ux = (cx - o.x) / len;
  const uy = (cy - o.y) / len;
  const out: number[] = [];
  for (const p of pts) {
    const dx = (p.x - o.x) / len;
    const dy = (p.y - o.y) / len;
    out.push(dx * ux + dy * uy, -dx * uy + dy * ux);
  }
  return out;
}

function isFontGlyphStroke(pts: readonly Point2D[]): boolean {
  if (!glyphSigIndex) {
    glyphSigIndex = new Map();
    for (const f of FONTS) {
      for (const g of Object.values(getBuiltInStrokeFont(f).glyphs)) {
        for (const st of g.strokes) {
          const sig = strokeSignature(st);
          if (!sig) continue;
          const list = glyphSigIndex.get(st.length) ?? [];
          list.push(sig);
          glyphSigIndex.set(st.length, list);
        }
      }
    }
  }
  const sig = strokeSignature(pts);
  if (!sig) return false;
  const cands = glyphSigIndex.get(pts.length);
  if (!cands) return false;
  return cands.some((c) => c.every((v, i) => Math.abs(v - sig[i]) < 2e-3));
}

const viewDocCache = new WeakMap<CadDocument, Map<string, CadDocument>>();
/**
 * `doc` as the engraved result shows it: the engraving layer turned on and thawed (what `applyEngravePlan` does), so
 * objects already on a hidden/frozen engraving layer are avoided and drawn in "After" instead of reappearing on Save.
 */
export function engraveViewDoc(doc: CadDocument, layerName: string): CadDocument {
  const key = layerName.toUpperCase();
  const idx = doc.layers.findIndex((l) => l.name.toUpperCase() === key);
  if (idx < 0 || (doc.layers[idx].visible && !doc.layers[idx].frozen)) return doc;
  let per = viewDocCache.get(doc);
  if (!per) {
    per = new Map();
    viewDocCache.set(doc, per);
  }
  let hit = per.get(key);
  if (!hit) {
    const layers = doc.layers.slice();
    layers[idx] = { ...layers[idx], visible: true, frozen: false };
    hit = { ...doc, layers };
    per.set(key, hit);
  }
  return hit;
}

// ── Proving exploded engraving: a set of polylines is old engraving when it is exactly a glyph of one of the
// single-line fonts — every stroke of the glyph present at one common scale, rotation and origin. A lone line, a V,
// a cross or a rectangle drawn as lines is never proven. Punctuation and one-stroke straight glyphs ("-", "1", "/")
// only count next to a proven glyph on the same baseline at the same size (so "-2" tails go, a bend line stays).
interface GlyphRef {
  sig: number[];
  strokes: Point2D[][];
  j: number;
  strong: boolean;
}
let glyphRefIndex: Map<number, GlyphRef[]> | null = null;

function glyphRefs(n: number): GlyphRef[] {
  if (!glyphRefIndex) {
    glyphRefIndex = new Map();
    for (const f of FONTS) {
      for (const ch of Object.keys(getBuiltInStrokeFont(f).glyphs)) {
        if (ch === ' ') continue;
        const strokes = layoutStrokeTextSegments(ch, pt(0, 0), 1, 0, f, 1, 'left').filter((s) => s.length >= 2);
        if (strokes.length === 0) continue;
        // One stroke of ≤ 3 points ("-", "1", "V", "7", "L") could be any mark: such glyphs only count in a text line.
        // A single self-closing stroke (O, 0, D) is also a plausible cut-out (an octagon): never removed on its own.
        const s0 = strokes[0];
        const oneClosed = strokes.length === 1 && Math.hypot(s0[0].x - s0[s0.length - 1].x, s0[0].y - s0[s0.length - 1].y) < 1e-9;
        // Two straight lines (X, T in SIMPLEX/ISO) are also a centre-mark "+" or a "T" tick at some rotation.
        const twoLines = strokes.length <= 2 && strokes.every((s) => s.length === 2);
        const oneSimple = (strokes.length === 1 && s0.length <= 3) || oneClosed || twoLines;
        // "%" (two boxes + slash) is distinctive enough on its own; other punctuation (+, =, °) needs a text line.
        const strong = (/[\p{L}\p{N}]/u.test(ch) || ch === '%') && !oneSimple;
        strokes.forEach((s, j) => {
          const sig = strokeSignature(s);
          if (!sig) return;
          const list = glyphRefIndex!.get(s.length) ?? [];
          list.push({ sig, strokes, j, strong });
          glyphRefIndex!.set(s.length, list);
        });
      }
    }
  }
  return glyphRefIndex.get(n) ?? [];
}

// Per document + engraving layer (the canvas ghost re-plans on every mouse move).
const provenCache = new WeakMap<CadDocument, Map<string, Set<string>>>();

function provenGlyphStrokes(cand: readonly PolylineEntity[]): Set<string> {
  const out = new Set<string>();
  if (cand.length === 0) return out;
  // Sorted first/last vertex x for exact stroke lookup (either direction).
  const byFirst = cand.map((e, i) => ({ x: e.vertices[0].x, i })).sort((a, b) => a.x - b.x);
  const byLast = cand.map((e, i) => ({ x: e.vertices[e.vertices.length - 1].x, i })).sort((a, b) => a.x - b.x);
  const lower = (arr: Array<{ x: number }>, x: number) => {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid].x < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const same = (a: readonly Point2D[], b: readonly Point2D[], tol: number, rev: boolean) => {
    if (a.length !== b.length) return false;
    for (let k = 0; k < a.length; k++) {
      const q = rev ? b[b.length - 1 - k] : b[k];
      if (Math.abs(a[k].x - q.x) > tol || Math.abs(a[k].y - q.y) > tol) return false;
    }
    return true;
  };
  // `skip` = entities already used by this glyph (ROMANS draws some serifs twice: each copy is its own entity).
  const find = (pts: Point2D[], tol: number, skip: readonly number[]): number => {
    for (const [arr, rev] of [[byFirst, false], [byLast, true]] as const) {
      for (let s = lower(arr, pts[0].x - tol); s < arr.length && arr[s].x <= pts[0].x + tol; s++) {
        if (!skip.includes(arr[s].i) && same(pts, cand[arr[s].i].vertices, tol, rev)) return arr[s].i;
      }
    }
    return -1;
  };
  interface Inst {
    k: number;
    rot: number;
    ox: number;
    oy: number;
    ids: number[];
  }
  const strong: Inst[] = [];
  const weak: Inst[] = [];
  const seen = new Set<string>();
  const taken = new Set<number>();
  cand.forEach((e, i) => {
    if (taken.has(i)) return;
    const v = e.vertices;
    const sig = strokeSignature(v);
    if (!sig) return;
    let cx = 0;
    let cy = 0;
    for (const q of v) {
      cx += q.x;
      cy += q.y;
    }
    cx /= v.length;
    cy /= v.length;
    for (const ref of glyphRefs(v.length)) {
      if (!ref.sig.every((x, n) => Math.abs(x - sig[n]) < 2e-3)) continue;
      const E = ref.strokes[ref.j];
      let ex = 0;
      let ey = 0;
      for (const q of E) {
        ex += q.x;
        ey += q.y;
      }
      ex /= E.length;
      ey /= E.length;
      const le = Math.hypot(ex - E[0].x, ey - E[0].y);
      const ls = Math.hypot(cx - v[0].x, cy - v[0].y);
      if (le < 1e-12 || ls < 1e-12) continue;
      const k = ls / le;
      const rot = Math.atan2(cy - v[0].y, cx - v[0].x) - Math.atan2(ey - E[0].y, ex - E[0].x);
      const c = Math.cos(rot);
      const s = Math.sin(rot);
      const ox = v[0].x - k * (E[0].x * c - E[0].y * s);
      const oy = v[0].y - k * (E[0].x * s + E[0].y * c);
      const tol = Math.max(1e-7, 2e-3 * k);
      const ids: number[] = [];
      let ok = true;
      for (const st of ref.strokes) {
        const w = st.map((q) => pt(ox + k * (q.x * c - q.y * s), oy + k * (q.x * s + q.y * c)));
        const hit = find(w, tol, ids);
        if (hit < 0) {
          ok = false;
          break;
        }
        ids.push(hit);
      }
      if (!ok) continue;
      const inst = { k, rot, ox, oy, ids };
      if (ref.strong) {
        strong.push(inst);
        for (const id of ids) taken.add(id);
        break;
      }
      // A one-stroke reading is ambiguous ("-" vs "_" at other sizes): keep every reading, the baseline decides.
      const key = `${ids.join(',')}@${k.toFixed(9)},${ox.toFixed(9)},${oy.toFixed(9)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      weak.push(inst);
    }
  });
  // Weak glyphs join a proven line of text: same size and angle, on its baseline, within a few characters.
  const near = (w: Inst, s: Inst) => {
    if (Math.abs(w.k - s.k) > 0.02 * s.k) return false;
    let da = Math.abs(w.rot - s.rot) % (2 * Math.PI);
    if (da > Math.PI) da = 2 * Math.PI - da;
    if (da > (0.5 * Math.PI) / 180) return false;
    const c = Math.cos(s.rot);
    const sn = Math.sin(s.rot);
    const dx = w.ox - s.ox;
    const dy = w.oy - s.oy;
    return Math.abs(-dx * sn + dy * c) <= 0.05 * s.k && Math.abs(dx * c + dy * sn) <= 3 * s.k;
  };
  const accepted = strong.slice();
  let grew = true;
  const used = new Set<Inst>();
  while (grew) {
    grew = false;
    for (const w of weak) {
      if (used.has(w) || !accepted.some((s) => near(w, s))) continue;
      used.add(w);
      accepted.push(w);
      grew = true;
    }
  }
  // A line made only of weak glyphs ("777", "74") counts when ≥ 2 different marks stand like characters.
  const rest = weak.filter((w) => !used.has(w));
  for (const w of rest) {
    if (used.has(w)) continue;
    const line = [w];
    for (let n = 0; n < line.length; n++) {
      for (const o of rest) {
        if (used.has(o) || line.includes(o) || o.ids.some((i) => line.some((l) => l.ids.includes(i)))) continue;
        if (near(o, line[n])) line.push(o);
      }
    }
    // Closed strokes (O, 0, D) never vouch for each other: two equal octagon cut-outs in a row are no "OO".
    const isClosed = (i: number) => {
      const v = cand[i].vertices;
      return Math.hypot(v[0].x - v[v.length - 1].x, v[0].y - v[v.length - 1].y) <= 1e-9 * Math.max(1, Math.abs(v[0].x), Math.abs(v[0].y));
    };
    const bent = line.filter((l) => l.ids.some((i) => cand[i].vertices.length >= 3 && !isClosed(i)));
    if (line.length >= 2 && bent.length >= 2) {
      for (const l of line) used.add(l);
      accepted.push(...line);
    }
  }
  for (const inst of accepted) for (const i of inst.ids) out.add(cand[i].id);
  return out;
}

function ringArea(r: readonly Point2D[]): number {
  let a = 0;
  for (let i = 0; i < r.length; i++) {
    const p = r[i];
    const q = r[(i + 1) % r.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

const blockLoopCache = new WeakMap<object, Map<string, boolean>>();

/** The region with its large "cut-out or reference frame?" rings treated as material (their edges stay obstacles). */
function withoutAmbiguous(region: Region): Region {
  const amb = new Set(region.ambiguous.map((a) => a.ring));
  return { ...region, holes: region.holes.filter((h) => !amb.has(h)), ambiguous: [] };
}

function buildRegion(
  doc: CadDocument,
  profile: EngraveProfile,
  entityIds?: readonly string[],
  atPoint?: Point2D,
  opts: { marksOk?: EngraveMarksConfirmation; ownIds?: ReadonlySet<string> } = {},
): Region {
  const only = entityIds && entityIds.length > 0 ? new Set(entityIds) : null;
  // Hidden / frozen layers are neither cut nor obstacles; neither is this row's own just-added engraving.
  const own = opts.ownIds;
  const visible = doc.entities.filter((e) => isEntityVisible(e, doc) && !(own && own.has(e.id)));
  const engr = visible.filter((e) => isEngraveEntity(e, profile.layer));
  const cutting = visible.filter((e) => !isEngraveEntity(e, profile.layer));

  let parts = safeParts(doc, cutting.map((e) => e.id));
  let best: ExtractedPart | null = null;
  if (only) {
    // The selection picks the part; the part still brings its own holes along.
    best = largest(parts.filter((p) => p.sourceEntityIds.some((id) => only.has(id))));
    if (!best) {
      parts = safeParts(doc, cutting.filter((e) => only.has(e.id)).map((e) => e.id));
      best = largest(parts);
    }
  } else if (atPoint) {
    // Manual placement: the part under the cursor (the innermost one when parts are nested).
    const under = parts.filter((p) => pointInRing(atPoint.x, atPoint.y, p.outerPolygon));
    best = under.reduce<ExtractedPart | null>((acc, p) => (acc === null || p.grossArea < acc.grossArea ? p : acc), null) ?? largest(parts);
  } else best = largest(parts);

  // Classify what is on the engraving layer. Only proven old engraving may be replaced: TEXT / MTEXT, and exploded
  // text proven glyph by glyph (provenGlyphStrokes). A lone line, a V, a cross, bend lines or a rectangle drawn as
  // lines is never text: it is kept (and, if it looks like engraving, the row warns). Any loop on the engraving layer
  // that is not proven engraving is cut geometry → layer conflict (blocked); it is never deleted.
  let layerConflict = false;
  const replaceable = new Set<string>();
  const cand: PolylineEntity[] = [];
  for (const e of engr) {
    if (e.type === 'text' || e.type === 'mtext') replaceable.add(e.id);
    else if (e.type === 'polyline' && !(e as PolylineEntity).closed) {
      const v = (e as PolylineEntity).vertices;
      // Engraving strokes are straight pieces only: a bulge (arc) means a drawn slot/arc, never exploded text.
      if (v.length < 2 || v.some((q) => Math.abs(q.bulge ?? 0) > 1e-9)) continue;
      cand.push(e as PolylineEntity);
    }
  }
  let perDoc = provenCache.get(doc);
  if (!perDoc) {
    perDoc = new Map();
    provenCache.set(doc, perDoc);
  }
  // The cache is per drawing and layer for the FULL candidate set: with the row's own engraving filtered out
  // (Replace off) the answer differs, so it is neither read nor written then.
  const cacheable = !(own && own.size > 0);
  let proven = cacheable ? perDoc.get(profile.layer.toUpperCase()) : undefined;
  if (!proven) {
    proven = provenGlyphStrokes(cand);
    if (cacheable) perDoc.set(profile.layer.toUpperCase(), proven);
  }
  for (const id of proven) replaceable.add(id);
  // Blocks keep their inner objects' own layers in the DXF: a block on CUT whose hole circle sits on the
  // engraving layer would put cut geometry on the engraving layer. Inserts in this part are checked for closed
  // shapes on that layer.
  // Objects on layer 0 inside a block take the layer of the insert that places them (nested: the inner insert's
  // effective layer), so they are checked on that effective layer.
  const blockHasEngraveCut = (name: string, depth: number, inherit: string): boolean => {
    const def = doc.blocks?.[name];
    if (!def || depth > 8) return false;
    const eff = (c: CadEntity) => (c.layer === '0' ? inherit : c.layer);
    if (def.entities.some((c) => c.type === 'insert' && blockHasEngraveCut((c as { blockName: string }).blockName, depth + 1, eff(c)))) return true;
    const want = profile.layer.toUpperCase();
    const onLayer = def.entities.filter((c) => c.type !== 'insert' && c.type !== 'text' && c.type !== 'mtext' && eff(c).toUpperCase() === want);
    if (onLayer.length === 0) return false;
    // Closed shapes, or open pieces (lines, arcs, polylines) that chain into a closed loop, are cut geometry;
    // a logo or exploded text kept in a block is fine.
    if (onLayer.some((c) => c.type === 'circle' || c.type === 'ellipse' || ((c.type === 'polyline' || c.type === 'spline') && Boolean((c as { closed?: boolean }).closed)))) return true;
    // The answer depends on the engraving layer: cache per definition AND layer.
    let perLayer = blockLoopCache.get(def);
    if (!perLayer) {
      perLayer = new Map();
      blockLoopCache.set(def, perLayer);
    }
    const cacheKey = `${want}|${def.entities.some((c) => c.layer === '0') ? inherit.toUpperCase() : ''}`;
    let loops = perLayer.get(cacheKey);
    if (loops === undefined) {
      try {
        loops = extractNestableParts({ ...doc, entities: onLayer }, onLayer.map((c) => c.id), { excludeNonCuttingLayers: false }).parts.length > 0;
      } catch {
        loops = false;
      }
      perLayer.set(cacheKey, loops);
    }
    return loops;
  };
  const conflictIds = new Set<string>();
  const conflictKinds = new Map<string, number>();
  const kind = (k: string) => conflictKinds.set(k, (conflictKinds.get(k) ?? 0) + 1);
  // A shape on the engraving layer may be confirmed as a mark only when it lies strictly inside a cut outline
  // (on another layer) — an outline, or a shape outside every part, stays a hard block.
  let confirmable = true;
  const cutOuters = safeParts(doc, cutting.map((e) => e.id)).map((p) => p.outerPolygon);
  const strictlyInsideCut = (ring: readonly Point2D[]): boolean =>
    cutOuters.some((o) => ring.every((q) => pointInRing(q.x, q.y, o)) && Math.abs(ringArea(o)) > Math.abs(ringArea(ring as Point2D[])) + 1e-9);
  const fmt = (v: number) => String(Number(v.toPrecision(3)));
  for (const e of visible) {
    if (e.type !== 'insert' || isEngraveEntity(e, profile.layer)) continue;
    // Any insert in the drawing (its bbox centre can lie outside a concave part, so no position filter).
    const bn = (e as { blockName: string }).blockName;
    if (blockHasEngraveCut(bn, 0, e.layer)) {
      conflictIds.add(e.id);
      kind(`closed shape inside block ${bn}`);
      // Block contents cannot be confirmed piecewise: explode the block or pick another layer.
      confirmable = false;
    }
  }
  if (engr.some((e) => !replaceable.has(e.id))) {
    const engrIds = new Set(engr.map((e) => e.id));
    for (const p of safeParts(doc, visible.map((e) => e.id), false)) {
      // Each ring on its own: the outer contour, then every hole (a hole lies inside the outline by construction).
      const holeIds = new Set(p.holes.flatMap((h) => h.sourceEntityIds));
      const rings = [
        { ids: p.sourceEntityIds.filter((id) => !holeIds.has(id)), poly: p.outerPolygon, isHole: false },
        ...p.holes.map((h) => ({ ids: h.sourceEntityIds, poly: h.polygon, isHole: true })),
      ];
      for (const ring of rings) {
        const mine = ring.ids.filter((id) => engrIds.has(id) && !replaceable.has(id));
        if (mine.length === 0) continue;
        // Mixed with cut-layer pieces (a ring half on each layer), or an outline that is not inside another cut
        // outline: never a mark.
        if (mine.length !== ring.ids.length || (!ring.isHole && !strictlyInsideCut(ring.poly))) confirmable = false;
        let bx0 = Infinity;
        let by0 = Infinity;
        let bx1 = -Infinity;
        let by1 = -Infinity;
        for (const q of ring.poly) {
          bx0 = Math.min(bx0, q.x);
          by0 = Math.min(by0, q.y);
          bx1 = Math.max(bx1, q.x);
          by1 = Math.max(by1, q.y);
        }
        const e = mine.length === 1 ? engr.find((x) => x.id === mine[0]) : undefined;
        const v = e?.type === 'polyline' ? (e as PolylineEntity).vertices : null;
        const size = `${fmt(bx1 - bx0)}×${fmt(by1 - by0)}`;
        kind(
          !ring.isHole && !strictlyInsideCut(ring.poly)
            ? `part outline ${size}`
            : e?.type === 'circle'
              ? `circle Ø${fmt(2 * (e as { radius: number }).radius)}`
              : v && !(e as PolylineEntity).closed && isFontGlyphStroke(v)
                ? `closed letter-like shape ${size}`
                : `closed ${mine.length > 1 ? 'loop of lines' : (e?.type ?? 'shape')} ${size}`,
        );
        for (const id of mine) conflictIds.add(id);
      }
    }
  }
  // A confirmation counts only for this layer and exactly the shapes that were shown (any change asks again).
  const conf = opts.marksOk;
  const marksConfirmed =
    conflictIds.size > 0 &&
    confirmable &&
    !!conf &&
    conf.layer.toUpperCase() === profile.layer.toUpperCase() &&
    [...conflictIds].every((id) => conf.ids.includes(id));
  const marksStale = !!conf && conflictIds.size > 0 && !marksConfirmed;
  // Confirmed marks stay (as obstacles) and no longer block.
  if (conflictIds.size > 0 && !marksConfirmed) layerConflict = true;

  const segs: Seg[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const holes: Point2D[][] = [];
  const ambiguous: Array<{ ring: Point2D[]; layer: string; ids: string[] }> = [];
  let longEdgeDeg: number | null = null;
  if (best) {
    ringSegs(best.outerPolygon, segs);
    for (const p of best.outerPolygon) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    for (const h of best.holes) {
      ringSegs(h.polygon, segs);
      holes.push(h.polygon);
    }
    // A closed cut-out inside the part is a hole whatever its layer is called (CENTER, TEXT, …) and even when its
    // layer is hidden — CAM importers often read every layer. Only the plate itself is picked by cutting layers.
    const ringBox = (r: readonly Point2D[]) => {
      let a = Infinity;
      let b = Infinity;
      let c = -Infinity;
      let d = -Infinity;
      for (const q of r) {
        a = Math.min(a, q.x);
        b = Math.min(b, q.y);
        c = Math.max(c, q.x);
        d = Math.max(d, q.y);
      }
      return [a, b, c, d];
    };
    const sameBox = (r1: readonly Point2D[], r2: readonly Point2D[]) => {
      const x = ringBox(r1);
      const y = ringBox(r2);
      const tolB = 1e-6 * Math.max(1, Math.abs(x[2] - x[0]), Math.abs(x[3] - x[1]));
      return x.every((v, i) => Math.abs(v - y[i]) <= tolB);
    };
    const others = doc.entities.filter((e) => !isEngraveEntity(e, profile.layer) && e.visible !== false).map((e) => e.id);
    const bestIds = new Set(best.sourceEntityIds);
    for (const p of safeParts(doc, others, false)) {
      // Each ring with its OWN source objects (the outline's, or one hole's).
      const holeIds = new Set(p.holes.flatMap((h) => h.sourceEntityIds));
      const rings = [
        { ring: p.outerPolygon, ids: p.sourceEntityIds.filter((id) => !holeIds.has(id)) },
        ...p.holes.map((h) => ({ ring: h.polygon, ids: h.sourceEntityIds })),
      ];
      for (const { ring, ids } of rings) {
        if (ring.length < 3 || sameBox(ring, best.outerPolygon) || holes.some((h) => sameBox(h, ring))) continue;
        if (!ring.every((q) => pointInRing(q.x, q.y, best!.outerPolygon))) continue;
        // Edges from the source curves at 0.02 mm (the polygon is a coarse inscribed one — not conservative).
        for (const id of ids) {
          const src = doc.entities.find((x) => x.id === id);
          if (src) for (const g of entitySegs(src, doc, mmToDocUnits(doc, 0.02))) segs.push(g);
        }
        ringSegs(ring, segs);
        // A ring that CROSSES a real hole (a bolt circle / centre line through the hole centres) is only an edge the
        // text keeps clear of — unless it covers most of the part (a big cut-out a pilot hole happens to cross).
        // Every other ring is a cut-out first. One that encloses real holes, or covers most of the part, may
        // instead be a reference frame: it stays a hole, and the row asks for a one-click "only a frame"
        // confirmation when the text only fits inside it (auto or manual) — never placed there silently.
        const large = Math.abs(ringArea(ring)) >= 0.8 * Math.abs(ringArea(best.outerPolygon));
        const crossesHole = best.holes.some(
          (h) => h.polygon.some((q) => pointInRing(q.x, q.y, ring)) && h.polygon.some((q) => !pointInRing(q.x, q.y, ring)),
        );
        if (crossesHole && !large) continue;
        const enclosesHole = best.holes.some((h) => h.polygon.every((q) => pointInRing(q.x, q.y, ring)));
        holes.push(ring);
        if (enclosesHole || large || crossesHole) {
          const srcId = ids.find((id) => !bestIds.has(id)) ?? ids[0];
          const src = doc.entities.find((x) => x.id === srcId);
          ambiguous.push({ ring, layer: src?.layer ?? '?', ids: [...ids].sort() });
        }
      }
    }
    let longest = 0;
    const ring = best.outerPolygon;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i];
      const b = ring[(i + 1) % ring.length];
      const l = Math.hypot(b.x - a.x, b.y - a.y);
      if (l > longest) {
        longest = l;
        longEdgeDeg = (Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI;
      }
    }
    // A circle-ish outer has no meaningful long edge.
    if (longest < Math.max(maxX - minX, maxY - minY) * 0.25) longEdgeDeg = null;
  }

  // Old engraving of THIS part is replaced (and so is no obstacle); engraving elsewhere is left alone.
  const outer = best ? best.outerPolygon : null;
  const removeIds: string[] = [];
  let keptLookalikes = 0;
  // A straight piece only looks like a letter stroke when it is about letter size (bend/scribe lines are longer).
  const letterMax = 2.5 * mmToDocUnits(doc, profile.textHeightMm);
  const looksLikeText = (v: readonly Point2D[]) =>
    isFontGlyphStroke(v) && (v.length > 2 || Math.hypot(v[1].x - v[0].x, v[1].y - v[0].y) <= letterMax);
  if (profile.replaceExisting && !layerConflict) {
    const candIds = new Set(cand.map((e) => e.id));
    for (const e of engr) {
      const a = entityAnchor(e, doc);
      const inside = !outer || (a && pointInRing(a.x, a.y, outer));
      if (!replaceable.has(e.id)) {
        // Never delete what is not proven engraving — but tell the user when it looks like old engraving.
        if (inside && candIds.has(e.id) && looksLikeText((e as PolylineEntity).vertices)) keptLookalikes++;
        continue;
      }
      if (inside) removeIds.push(e.id);
    }
  }
  const removing = new Set(removeIds);
  // The part's own curves (sampled to 0.02 mm, so round holes are measured exactly) and everything else
  // (other parts, open lines, bend lines, kept engraving) are obstacles.
  const tol = mmToDocUnits(doc, 0.02);
  for (const e of visible) {
    if (removing.has(e.id)) continue;
    for (const g of entitySegs(e, doc, tol)) segs.push(g);
  }
  if (!best) {
    for (const g of segs) {
      minX = Math.min(minX, g.ax, g.bx);
      maxX = Math.max(maxX, g.ax, g.bx);
      minY = Math.min(minY, g.ay, g.by);
      maxY = Math.max(maxY, g.ay, g.by);
    }
  }
  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 0;
    maxY = 0;
  }
  return {
    outer,
    holes,
    segs,
    bbox: { minX, minY, maxX, maxY },
    partCount: parts.length,
    longEdgeDeg,
    removeIds,
    layerConflict,
    keptLookalikes,
    ambiguous,
    conflictIds: [...conflictIds],
    conflictKinds: [...conflictKinds].map(([k, n]) => (n > 1 ? `${n}× ${k}` : k)),
    conflictConfirmable: confirmable,
    marksConfirmed,
    marksStale,
  };
}

function normalizeReadableDeg(deg: number): number {
  let d = ((deg % 360) + 360) % 360;
  if (d > 90 && d <= 270) d -= 180;
  if (d > 270) d -= 360;
  return Math.abs(d) < 1e-9 ? 0 : d;
}

/** Clearance of a rotated w×h block centred at (cx,cy) to all segments (-1 when touching/crossing). Early-outs below `need`. */
function blockClearance(region: Region, cx: number, cy: number, hw: number, hh: number, rad: number, need: number): number {
  const c = Math.cos(-rad);
  const s = Math.sin(-rad);
  const radius = Math.hypot(hw, hh);
  let best = Infinity;
  for (const g of region.segs) {
    // Quick reject: a segment whose bbox lies outside the block's bounding circle grown by the current best
    // distance cannot be closer than `best`.
    if (best !== Infinity) {
      const r = radius + best;
      if (
        Math.min(g.ax, g.bx) > cx + r ||
        Math.max(g.ax, g.bx) < cx - r ||
        Math.min(g.ay, g.by) > cy + r ||
        Math.max(g.ay, g.by) < cy - r
      ) {
        continue;
      }
    }
    const ax = (g.ax - cx) * c - (g.ay - cy) * s;
    const ay = (g.ax - cx) * s + (g.ay - cy) * c;
    const bx = (g.bx - cx) * c - (g.by - cy) * s;
    const by = (g.bx - cx) * s + (g.by - cy) * c;
    const d = distBoxSeg(hw, hh, ax, ay, bx, by);
    if (d < best) best = d;
    if (best < need) return best;
  }
  return best;
}

function insideMaterial(region: Region, x: number, y: number): boolean {
  if (!region.outer) return true;
  if (!pointInRing(x, y, region.outer)) return false;
  for (const h of region.holes) if (pointInRing(x, y, h)) return false;
  return true;
}

function blockCorners(cx: number, cy: number, hw: number, hh: number, rad: number): Point2D[] {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [
    [-hw, -hh],
    [hw, -hh],
    [hw, hh],
    [-hw, hh],
  ].map(([x, y]) => pt(cx + x * c - y * s, cy + x * s + y * c));
}

interface Candidate {
  x: number;
  y: number;
  rotDeg: number;
  clearance: number;
  score: number;
}

// Ridge points of the material (local maxima of point clearance), climbed from the local maxima of a cell-centre
// grid (at most 48). Cached per region: the shrink loop asks again at every height.
const peaksCache = new WeakMap<Region, Array<{ x: number; y: number }>>();
function climbPeaks(region: Region): Array<{ x: number; y: number }> {
  const hit = peaksCache.get(region);
  if (hit) return hit;
  const { minX, minY, maxX, maxY } = region.bbox;
  const W = maxX - minX;
  const H = maxY - minY;
  const pointClr = (x: number, y: number) => (insideMaterial(region, x, y) ? blockClearance(region, x, y, 0, 0, 0, -Infinity) : -Infinity);
  // Cell-centre samples (never on the outline, where point-in-ring is ambiguous) and every local maximum of the
  // grid as a seed, so each separate pocket/strip is climbed — not 12 seeds all in the widest pocket.
  const M = 18;
  const grid: number[][] = [];
  for (let i = 0; i < M; i++) {
    grid.push([]);
    for (let j = 0; j < M; j++) grid[i].push(pointClr(minX + (W * (i + 0.5)) / M, minY + (H * (j + 0.5)) / M));
  }
  const seeds: Array<{ x: number; y: number; c: number }> = [];
  for (let i = 0; i < M; i++) {
    for (let j = 0; j < M; j++) {
      const c = grid[i][j];
      if (!Number.isFinite(c)) continue;
      let peak = true;
      for (let di = -1; di <= 1 && peak; di++) {
        for (let dj = -1; dj <= 1; dj++) {
          if ((di || dj) && grid[i + di]?.[j + dj] !== undefined && grid[i + di][j + dj] > c) {
            peak = false;
            break;
          }
        }
      }
      if (peak) seeds.push({ x: minX + (W * (i + 0.5)) / M, y: minY + (H * (j + 0.5)) / M, c });
    }
  }
  seeds.sort((p, q) => q.c - p.c); // bounded below: a long ridge can yield many equal peaks
  const out: Array<{ x: number; y: number }> = [];
  const seen = new Set<string>();
  for (const sd of seeds.slice(0, 48)) {
    let { x, y, c } = sd;
    let st = Math.max(W, H) / M / 2;
    for (let iter = 0; iter < 8; iter++, st /= 2) {
      for (let moved = true, guard = 0; moved && guard < 40; guard++) {
        moved = false;
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const) {
          const c2 = pointClr(x + dx * st, y + dy * st);
          if (c2 > c + 1e-12) {
            x += dx * st;
            y += dy * st;
            c = c2;
            moved = true;
          }
        }
      }
    }
    const key = `${x.toFixed(3)},${y.toFixed(3)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ x, y });
  }
  peaksCache.set(region, out);
  return out;
}

/**
 * Search the best centre/rotation for a w×h block inside the region. Maximises clearance (capped so the
 * text does not drift into a far corner) and prefers the part centre on ties. Coarse grid + 2 refinements.
 */
function searchPlacement(
  region: Region,
  hw: number,
  hh: number,
  rotations: number[],
  margin: number,
): Candidate | null {
  const { minX, minY, maxX, maxY } = region.bbox;
  const W = maxX - minX;
  const H = maxY - minY;
  if (W <= 0 || H <= 0) return null;
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  const diag = Math.hypot(W, H);
  const cap = margin + Math.max(hh, hw * 0.25);
  let best: Candidate | null = null;
  const evalAt = (x: number, y: number, rotDeg: number, requireFit: boolean): Candidate | null => {
    if (!insideMaterial(region, x, y)) return null;
    const clr = blockClearance(region, x, y, hw, hh, (rotDeg * Math.PI) / 180, requireFit ? margin : -Infinity);
    if (requireFit && clr < margin) return null;
    const centreBias = Math.hypot(x - midX, y - midY) / diag;
    const rotPenalty = rotDeg === rotations[0] ? 0 : 0.02 * cap;
    return { x, y, rotDeg, clearance: clr, score: Math.min(clr, cap) - centreBias * cap * 0.5 - rotPenalty };
  };
  const N = 26;
  for (const rot of rotations) {
    for (let i = 0; i <= N; i++) {
      for (let j = 0; j <= N; j++) {
        const c = evalAt(minX + (W * i) / N, minY + (H * j) / N, rot, true);
        if (c && (!best || c.score > best.score)) best = c;
      }
    }
    // also the exact centre (symmetric parts)
    const c0 = evalAt(midX, midY, rot, true);
    if (c0 && (!best || c0.score > best.score)) best = c0;
  }
  if (!best) {
    // Narrow usable strips can fall between grid samples: test the text box at the material's "ridge" points
    // (computed once per region and reused on every shrink step).
    const tops = climbPeaks(region);
    for (const tp of tops) {
      for (const rot of rotations) {
        const fit = evalAt(tp.x, tp.y, rot, true);
        if (fit && (!best || fit.score > best.score)) best = fit;
      }
    }
  }
  if (!best) return null;
  let step = Math.max(W, H) / N;
  for (let iter = 0; iter < 3; iter++) {
    step /= 3;
    const base: Candidate = best;
    for (let i = -3; i <= 3; i++) {
      for (let j = -3; j <= 3; j++) {
        const c = evalAt(base.x + i * step, base.y + j * step, base.rotDeg, true);
        if (c && c.score > best.score) best = c;
      }
    }
  }
  return best;
}

/** Best "least bad" spot when nothing fits: maximise clearance without the fit requirement. */
function searchLeastBad(region: Region, hw: number, hh: number, rotations: number[]): Candidate | null {
  const { minX, minY, maxX, maxY } = region.bbox;
  const W = maxX - minX;
  const H = maxY - minY;
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;
  let best: Candidate | null = null;
  const N = 16;
  for (const rot of rotations) {
    for (let i = 0; i <= N; i++) {
      for (let j = 0; j <= N; j++) {
        const x = minX + (W * i) / N;
        const y = minY + (H * j) / N;
        if (!insideMaterial(region, x, y)) continue;
        const clr = blockClearance(region, x, y, hw, hh, (rot * Math.PI) / 180, -Infinity);
        // Ties (e.g. every spot overlaps) go to the spot nearest the part centre, not the bottom-left corner.
        const d = Math.hypot(x - midX, y - midY);
        if (!best || clr > best.clearance + 1e-9 || (Math.abs(clr - best.clearance) <= 1e-9 && d < best.score)) {
          best = { x, y, rotDeg: rot, clearance: clr, score: d };
        }
      }
    }
  }
  return best;
}

function fmtLen(v: number, units: CadUnit): string {
  const prec = units === 'm' || units === 'ft' ? 4 : units === 'in' || units === 'cm' ? 3 : 1;
  return `${Number(v.toFixed(prec))} ${units}`;
}

/**
 * Plan the engraving for one drawing: resolve the text, find a placement inside the part and report
 * status/warnings. Pure — never mutates `doc`.
 */
export function planEngraving(
  doc: CadDocument,
  input: EngraveFileInput,
  profile: EngraveProfile,
  options: EngravePlanOptions = {},
): EngravePlan {
  const units = doc.settings.units;
  const warnings: string[] = [];
  const ctx: EngraveTemplateContext = { fileName: input.fileName, index: input.index, date: options.date };
  const mainRes = renderEngraveTemplateDetailed(profile.template, ctx);
  const subRes = renderEngraveTemplateDetailed(profile.subTemplate, ctx);
  const text = normalizeEngraveText((input.textOverride ?? mainRes.text).trim(), profile.font);
  const subText = normalizeEngraveText((input.subTextOverride ?? subRes.text).trim(), profile.font);
  const templateErrors = [
    ...(input.textOverride === undefined ? mainRes.errors : []),
    ...(input.subTextOverride === undefined ? subRes.errors : []),
  ];
  if (templateErrors.length) warnings.push(`Template error: ${templateErrors.join('; ')} — fix the template or type the text for this file.`);
  const destLayer = doc.layers.find((l) => l.name.toUpperCase() === profile.layer.toUpperCase());
  if (destLayer && (!destLayer.visible || destLayer.frozen)) {
    warnings.push(
      `Engraving layer "${destLayer.name}" is ${destLayer.frozen ? 'frozen' : 'turned off'} in this drawing — it is turned on in the result so the engraving shows and the machine does not ignore it. Pick another layer if it must stay off.`,
    );
  }
  const bad = findUnsupportedEngraveChars(`${text}${subText}`, profile.font);
  // The result turns the engraving layer on: plan against what will be visible in the saved file.
  doc = engraveViewDoc(doc, profile.layer);

  let region = buildRegion(doc, profile, input.entityIds, input.manual?.center, {
    marksOk: input.marksOk,
    // Only with Replace off: with Replace on, the row's own earlier engraving is replaced like any old one.
    ownIds: !profile.replaceExisting && input.ownIds?.length ? new Set(input.ownIds) : undefined,
  });
  // Confirmed reference frames are not cut-outs (still edges for the margin): every such shape on the batch-wide
  // frame layers, or the one shape this row confirmed (same layer AND same objects — another shape asks again).
  const frameLayers = new Set(profile.frameLayers.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean));
  const rowFrame = input.frameOk;
  const framed = region.ambiguous.filter(
    (a) =>
      frameLayers.has(a.layer.toUpperCase()) ||
      (!!rowFrame &&
        rowFrame.layer.toUpperCase() === a.layer.toUpperCase() &&
        rowFrame.ids.length === a.ids.length &&
        a.ids.every((id) => rowFrame.ids.includes(id))),
  );
  if (framed.length > 0) {
    const drop = new Set(framed.map((a) => a.ring));
    region = { ...region, holes: region.holes.filter((h) => !drop.has(h)), ambiguous: region.ambiguous.filter((a) => !drop.has(a.ring)) };
    const names = [...new Set(framed.map((a) => a.layer))].join(', ');
    warnings.push(`Closed shape(s) on layer ${names} treated as reference frame(s) (confirmed) — the text may sit inside them.`);
  }
  const prefH = mmToDocUnits(doc, profile.textHeightMm);
  const minH = Math.min(prefH, mmToDocUnits(doc, profile.minTextHeightMm));
  const margin = mmToDocUnits(doc, profile.marginMm);
  const maxW = profile.maxWidthMm > 0 ? mmToDocUnits(doc, profile.maxWidthMm) : Infinity;

  const blank = (status: EngraveStatus): EngravePlan => ({
    fileName: input.fileName,
    text,
    subText,
    status,
    fits: false,
    warnings,
    center: pt((region.bbox.minX + region.bbox.maxX) / 2, (region.bbox.minY + region.bbox.maxY) / 2),
    rotationDeg: 0,
    height: prefH,
    subHeight: prefH * profile.subLineRatio,
    box: [],
    strokes: [],
    clearance: 0,
    outer: region.outer,
    holeCount: region.holes.length,
    units,
    mainAnchor: pt(0, 0),
    subAnchor: null,
    removeIds: [],
    conflictIds: region.conflictIds,
    conflictConfirmable: region.conflictConfirmable,
    marksConfirmed: region.marksConfirmed,
  });

  if (!text && !subText) {
    if (templateErrors.length) return blank('template-error');
    warnings.push('Nothing to engrave: the template gives an empty text. Type a text or change the template.');
    return blank('empty');
  }
  if (region.layerConflict) {
    const n = region.conflictIds.length;
    warnings.push(
      `${n} closed shape(s) on layer "${profile.layer}" (${region.conflictKinds.join(', ')}) — framed in red in Before. ` +
        (region.conflictConfirmable
          ? `They could be cut holes, and the engraving would share their layer. If they are marking dots, logos or old engraving, confirm “These are marks, not cuts”; if they are cuts, pick another engraving layer.`
          : `They include the part outline, a shape outside the part or a block, so they are treated as cut geometry — pick another engraving layer (or explode / move them).`) +
        (region.marksStale ? ' The earlier confirmation no longer matches (layer or shapes changed) — check again.' : ''),
    );
    return blank('layer-conflict');
  }
  if (region.marksConfirmed) {
    warnings.push(`${region.conflictIds.length} closed shape(s) on layer "${profile.layer}" kept as marks (confirmed) — the text keeps clear of them.`);
  }
  {
    // Each engraving object carries the pen itself; an existing layer keeps its own colour (other objects on it
    // follow that colour), so say so when they differ instead of silently writing two different pens.
    const lay = doc.layers.find((l) => l.name.toUpperCase() === profile.layer.toUpperCase());
    if (lay && typeof lay.colorAci === 'number' && lay.colorAci !== profile.aci) {
      warnings.push(
        `Layer "${lay.name}" already exists with colour ${lay.colorAci}: the engraving objects get pen ${profile.aci} themselves, the layer keeps colour ${lay.colorAci}. If your CAM program reads the pen from the layer, choose pen ${lay.colorAci} or another layer.`,
      );
    }
  }
  if (region.keptLookalikes > 0) {
    warnings.push(
      `${region.keptLookalikes} line(s) on layer "${profile.layer}" in this part look like old engraving but are not a complete text — they are kept. Check the After view; delete them by hand if they are old engraving.`,
    );
  }
  if (region.partCount > 1 && !input.manual) {
    warnings.push(`${region.partCount} closed parts found — text placed in ${input.entityIds?.length ? 'the selected' : 'the largest'} one.`);
  }

  let tooWide = false;
  const finish = (
    status: EngraveStatus,
    cx: number,
    cy: number,
    rotDeg: number,
    h: number,
    layout: BlockLayout,
    clearance: number,
  ): EngravePlan => {
    const rad = (rotDeg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const tf = (p: Point2D) => pt(cx + p.x * c - p.y * s, cy + p.x * s + p.y * c);
    let st = status;
    if ((st === 'ok' || st === 'scaled' || st === 'manual') && tooWide) st = 'no-fit';
    if (templateErrors.length) st = 'template-error';
    else if (bad.length) {
      warnings.push(`Font "${profile.font}" cannot draw: ${bad.join(' ')} — edit the text (these characters would be missing on the part).`);
      st = 'unsupported';
    }
    return {
      fileName: input.fileName,
      text,
      subText,
      status: st,
      fits: st === 'ok' || st === 'scaled' || st === 'manual',
      warnings,
      center: pt(cx, cy),
      rotationDeg: rotDeg,
      height: h,
      subHeight: h * profile.subLineRatio,
      box: blockCorners(cx, cy, layout.width / 2, layout.height / 2, rad),
      strokes: layout.strokes.map((st2) => st2.map(tf)),
      clearance,
      outer: region.outer,
      holeCount: region.holes.length,
      units,
      mainAnchor: tf(layout.mainAnchor),
      subAnchor: layout.subAnchor ? tf(layout.subAnchor) : null,
      removeIds: region.removeIds,
      conflictIds: region.conflictIds,
      conflictConfirmable: region.conflictConfirmable,
      marksConfirmed: region.marksConfirmed,
    };
  };

  const layoutAt = (h: number) => layoutBlock(text, subText, h, profile.subLineRatio, profile.font, profile.align, profile.output === 'text');
  /** Largest height ≤ h0 whose block respects the max width (never below the minimum). */
  const widthLimited = (h0: number): { h: number; layout: BlockLayout } => {
    let hh = h0;
    let lay = layoutAt(hh);
    if (lay.width > maxW) {
      hh = Math.max(minH, (hh * maxW) / lay.width);
      lay = layoutAt(hh);
    }
    tooWide = lay.width > maxW + 1e-9;
    return { h: hh, layout: lay };
  };
  const wideWarning = () => {
    if (tooWide) {
      warnings.push(
        `Text is wider than the max width ${fmtLen(maxW, units)} even at the minimum height ${fmtLen(minH, units)}. Shorten the text or raise the max width.`,
      );
    }
  };

  if (input.manual) {
    const { center, rotationDeg: rotDeg } = input.manual;
    const startH = input.manual.height && input.manual.height > 0 ? Math.max(minH, Math.min(input.manual.height, prefH)) : prefH;
    let { h, layout } = widthLimited(startH);
    wideWarning();
    const rad = (rotDeg * Math.PI) / 180;
    // A spot inside a ring that may be a cut-out or only a reference frame is checked as if it were a frame, but
    // never commits until the row confirms "only a frame" (then the ring is no longer ambiguous).
    const inFrame = region.ambiguous.find((a) => pointInRing(center.x, center.y, a.ring));
    const reg = inFrame ? withoutAmbiguous(region) : region;
    const inside = insideMaterial(reg, center.x, center.y);
    let clr = blockClearance(reg, center.x, center.y, layout.width / 2, layout.height / 2, rad, -Infinity);
    // Shrink at the fixed spot (never below the minimum height) until the margin is respected.
    for (let i = 0; inside && clr < margin - 1e-9 && h > minH + 1e-9 && i < 40; i++) {
      h = Math.max(minH, h * 0.88);
      layout = layoutAt(h);
      clr = blockClearance(reg, center.x, center.y, layout.width / 2, layout.height / 2, rad, -Infinity);
    }
    // The margin applies to every edge/hole/line, also when the drawing has no closed contour.
    const ok = inside && clr >= margin - 1e-9;
    if (!ok) {
      warnings.push(
        inside
          ? `Text at this spot is closer than the ${fmtLen(margin, units)} margin to an edge or hole, even at the minimum height ${fmtLen(minH, units)}.`
          : 'This spot is outside the part (or inside a hole).',
      );
    } else if (h < startH - 1e-9) {
      warnings.push(`Text shrunk from ${fmtLen(startH, units)} to ${fmtLen(h, units)} to keep the ${fmtLen(margin, units)} margin at this spot.`);
    }
    if (ok && inFrame) {
      warnings.push(
        `This spot is inside a closed shape on layer "${inFrame.layer}" that is treated as a cut-out. If it is only a reference frame, confirm “Only a frame — engrave inside” in the details.`,
      );
      return { ...finish('no-fit', center.x, center.y, rotDeg, h, layout, clr), frameLayer: inFrame.layer, frameIds: inFrame.ids };
    }
    return finish(ok ? 'manual' : 'no-fit', center.x, center.y, rotDeg, h, layout, clr);
  }

  let { h, layout } = widthLimited(prefH);
  wideWarning();

  if (!region.outer) {
    warnings.push('No closed outer contour found — text placed at the drawing centre. Move it on the canvas or close the contour (JOIN / PEDIT).');
    const cx = (region.bbox.minX + region.bbox.maxX) / 2;
    const cy = (region.bbox.minY + region.bbox.maxY) / 2;
    const rot = typeof profile.rotation === 'number' ? profile.rotation : 0;
    return finish('no-contour', cx, cy, rot, h, layout, 0);
  }

  const rotations: number[] = [];
  if (typeof profile.rotation === 'number') rotations.push(profile.rotation);
  else {
    rotations.push(0);
    if (region.longEdgeDeg !== null) {
      const d = normalizeReadableDeg(region.longEdgeDeg);
      if (!rotations.some((r) => Math.abs(r - d) < 0.5)) rotations.push(d);
    }
    if (!rotations.some((r) => Math.abs(r - 90) < 0.5)) rotations.push(90);
  }

  const autoSearch = (reg: Region, h0: number, layout0: BlockLayout) => {
    let hh = h0;
    let lay = layout0;
    for (let iter = 0; iter < 40; iter++) {
      const c = searchPlacement(reg, lay.width / 2, lay.height / 2, rotations, margin);
      if (c) return { cand: c, h: hh, layout: lay };
      if (hh <= minH + 1e-9) break;
      hh = Math.max(minH, hh * 0.88);
      lay = layoutAt(hh);
    }
    return null;
  };
  let found = autoSearch(region, h, layout);
  if (!found && region.ambiguous.length > 0) {
    // Nothing fits with the large ring(s) as cut-outs: they may be reference frames — try inside, and say so.
    // Never auto-saved: the row stays blocked until the user drags the text there (a manual spot) on purpose.
    const inner = autoSearch(withoutAmbiguous(region), h, layout);
    if (inner) {
      // The ring that actually holds the found spot (the smallest one when nested): that is the layer to confirm.
      const holding = region.ambiguous.filter((a) => pointInRing(inner.cand.x, inner.cand.y, a.ring));
      const inFrame = holding.reduce<(typeof holding)[number] | undefined>(
        (acc, a) => (!acc || Math.abs(ringArea(a.ring)) < Math.abs(ringArea(acc.ring)) ? a : acc),
        undefined,
      );
      const frame = inFrame ?? region.ambiguous[0];
      const fl = frame.layer;
      warnings.push(
        `Text only fits inside a closed shape on layer "${fl}" (large, or around the part's holes) — it is treated as a cut-out. If it is only a reference frame, confirm “Only a frame — engrave inside” in the details.`,
      );
      return {
        ...finish('no-fit', inner.cand.x, inner.cand.y, inner.cand.rotDeg, inner.h, inner.layout, inner.cand.clearance),
        frameLayer: fl,
        frameIds: frame.ids,
      };
    }
  }
  if (found) {
    h = found.h;
    layout = found.layout;
    const cand = found.cand;
    {
      const scaled = h < prefH - 1e-9;
      if (scaled && !tooWide) {
        warnings.push(
          `Text shrunk from ${fmtLen(prefH, units)} to ${fmtLen(h, units)} to fit inside the part with a ${fmtLen(margin, units)} margin.`,
        );
      }
      return finish(scaled ? 'scaled' : 'ok', cand.x, cand.y, cand.rotDeg, h, layout, cand.clearance);
    }
  }
  if (!found) {
    h = minH;
    layout = layoutAt(h);
  }
  const lb = searchLeastBad(region, layout.width / 2, layout.height / 2, rotations);
  warnings.push(
    `Text does not fit inside the part even at the minimum height ${fmtLen(minH, units)} with a ${fmtLen(margin, units)} margin. Shorten the text, lower the minimum height or margin, or drag it to a free spot in the After view.`,
  );
  if (!lb) {
    return finish('no-fit', (region.bbox.minX + region.bbox.maxX) / 2, (region.bbox.minY + region.bbox.maxY) / 2, rotations[0], h, layout, -1);
  }
  return finish('no-fit', lb.x, lb.y, lb.rotDeg, h, layout, lb.clearance);
}

// ───────────────────────────────────────────── Apply ─────────────────────────────────────────────

export interface EngraveApplyResult {
  doc: CadDocument;
  /** IDs of the new engraving entities. */
  addedIds: string[];
  /** Number of old objects removed from the engraving layer. */
  removedCount: number;
}

function ensureLayer(layers: Layer[], profile: EngraveProfile): Layer[] {
  const hex = aciToHex(profile.aci);
  // An existing layer keeps its colour (each engraving entity carries its own pen), but it is turned on and thawed:
  // engraving on a hidden/frozen layer would not show and is skipped by many CAM programs (the plan warns about it).
  const idx = layers.findIndex((l) => l.name.toUpperCase() === profile.layer.toUpperCase());
  if (idx >= 0) {
    const l = layers[idx];
    if (l.visible && !l.frozen) return layers;
    const next = layers.slice();
    next[idx] = { ...l, visible: true, frozen: false };
    return next;
  }
  return [
    ...layers,
    {
      name: profile.layer,
      color: hex,
      colorAci: profile.aci,
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
      description: 'Engraving (single-line text)',
    },
  ];
}

export function engraveTextStyleName(font: StrokeFontFamily): string {
  return `${ENGRAVE_STYLE_PREFIX}${font.toUpperCase()}`;
}

function engraveStyleMatches(s: TextStyle, font: StrokeFontFamily): boolean {
  return s.strokeFont === font && Math.abs((s.widthFactor ?? 1) - 1) < 1e-9 && Math.abs((s.obliqueDeg ?? 0) - (font === 'iso' ? 10.2 : 0)) < 1e-6 && !s.height;
}

/**
 * The text style the engraving uses: `ENGRAVE_<FONT>` with the metrics the preview used. A same-named style with
 * other metrics in the input file is left alone (other text may use it); the engraving gets `ENGRAVE_<FONT>_2`, … so
 * the saved text is never wider than the green "Fits" and no other text changes.
 */
function pickStyle(styles: TextStyle[] | undefined, font: StrokeFontFamily): { name: string; styles: TextStyle[] } {
  const list = styles ?? [];
  const base = engraveTextStyleName(font);
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : `${base}_${i}`;
    const s = list.find((x) => x.name.toUpperCase() === name);
    if (s && engraveStyleMatches(s, font)) return { name: s.name, styles: list };
    if (!s) {
      return {
        name,
        styles: [
          ...list,
          {
            name,
            fontFamily: 'sans',
            strokeFont: font,
            height: 0,
            widthFactor: 1,
            // The built-in ISO stroke font is slanted (skew 0.18 ≈ 10.2°); write the same slant so CAD shows it alike.
            obliqueDeg: font === 'iso' ? 10.2 : 0,
            bold: false,
            italic: false,
          },
        ],
      };
    }
  }
}

/** Add the planned engraving to a copy of `doc` (layer + stroke-font style created as needed). */
export function applyEngravePlan(doc: CadDocument, plan: EngravePlan, profile: EngraveProfile): EngraveApplyResult {
  const color = aciToHex(profile.aci);
  const base = {
    layer: profile.layer,
    color,
    colorAci: profile.aci,
    linetype: 'BYLAYER' as const,
    lineweight: -1,
    ltscale: 1,
    visible: true,
  };
  // Only the old engraving of this part (planned in `removeIds`) is replaced; other parts keep theirs.
  const removeSet = profile.replaceExisting ? new Set(plan.removeIds) : new Set<string>();
  const removed = removeSet.size ? doc.entities.filter((e) => removeSet.has(e.id)) : [];
  const kept = removed.length ? doc.entities.filter((e) => !removeSet.has(e.id)) : doc.entities;
  const added: CadEntity[] = [];
  const style = profile.output === 'text' ? pickStyle(doc.textStyles, profile.font) : null;
  if (plan.status !== 'empty' && plan.status !== 'layer-conflict') {
    if (profile.output === 'polylines') {
      for (const s of plan.strokes) {
        if (s.length < 2) continue;
        const pl: PolylineEntity = {
          ...base,
          id: createId(),
          type: 'polyline',
          vertices: s.map((p) => ({ x: p.x, y: p.y })),
          closed: false,
        };
        added.push(pl);
      }
    } else {
      const rotation = (plan.rotationDeg * Math.PI) / 180;
      const styleName = style!.name;
      const mk = (text: string, anchor: Point2D, height: number): TextEntity => ({
        ...base,
        id: createId(),
        type: 'text',
        position: anchor,
        text,
        height,
        rotation,
        align: profile.align,
        styleName,
      });
      if (plan.text) added.push(mk(plan.text, plan.mainAnchor, plan.height));
      if (plan.subText && plan.subAnchor) added.push(mk(plan.subText, plan.subAnchor, plan.subHeight));
    }
  }
  const next: CadDocument = {
    ...doc,
    layers: ensureLayer(doc.layers, profile),
    textStyles: style ? style.styles : doc.textStyles,
    entities: [...kept, ...added],
    modifiedAt: new Date().toISOString(),
  };
  return { doc: next, addedIds: added.map((e) => e.id), removedCount: removed.length };
}

/** Output file name for a batch save: same name in a new folder (`suffix` empty) or `<base><suffix>.dxf`. */
export function engravedOutputFileName(fileName: string, suffix: string): string {
  const { base } = splitName(fileName);
  const safeSuffix = suffix.replace(/[<>:"/\\|?*]/g, '_');
  return `${base}${safeSuffix}.dxf`;
}
