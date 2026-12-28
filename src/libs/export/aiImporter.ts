import {
  bboxCenter,
  bboxSize,
  isBBoxValid,
  Matrix2D,
  matApply,
  matMultiply,
  Point2D,
} from '@geom/index';
import {
  CadDocument,
  CadEntity,
  createBlankDocument,
  createId,
  documentBBox,
  Layer,
  LinetypeName,
} from '@core/index';
import {
  BaseEntityStyle,
  cadColor,
  componentsToHex,
  convertSubPathToCadEntity,
  DEFAULT_CURVE_TOLERANCE_MM,
  DiscoveredLayerInfo,
  importPdfToCadDocument,
  linetypeFromDash,
  PT_TO_MM,
  sanitizeCadLayerName,
  VectorSubPath,
} from './pdfImporter';

/**
 * Pure TypeScript Adobe Illustrator (.ai) Importer (AIIMPORT) — ZERO external dependencies!
 *
 * Supports:
 * 1. PDF-compatible `.ai` files (Illustrator CS+ with "Create PDF Compatible File", ~95% of real-world `.ai` files):
 *    - Preserves Illustrator layers via PDF OCG (`/OCProperties` + `/OC /MCn BDC ... EMC`)
 *    - Recognizes 4-bezier circles & circular arcs as native CAD `Circle`, `Arc`, and bulged `Polyline` entities
 *    - Preserves non-circular cubic Bezier paths as exact degree-3 NURBS splines or <= 0.05 mm adaptive contours
 *    - Ignores clipping paths (`W n` / `W* n`), 0-opacity masks, and artboard background white fills
 *    - Detects Illustrator's placeholder PDF ("saved without PDF Content") and returns an actionable message
 * 2. Legacy PostScript `.ai` files (`%!PS-Adobe` / DOS EPS binary wrapper — Illustrator 3–8):
 *    - Bounded pure-TS interpreter for vector path operators (`m`, `l`/`L`, `c`/`C`, `v`/`V`, `y`/`Y`,
 *      `s`/`S`, `f`/`F`, `b`/`B`, `n`/`N`, `W`, `u`/`U`, `*u`/`*U`, `q`/`Q`, `cm`/`concat`, colors, dashes),
 *      `%%HiResBoundingBox` / `%%BoundingBox`, and `%AI5_BeginLayer`..`%AI5_EndLayer` (`Lb`/`Ln`/`LB`) layers.
 */

const MAX_AI_INPUT_BYTES = 50 * 1024 * 1024;
const MAX_PS_OPS = 2_000_000;
const MAX_PS_ENTITIES = 100_000;
const MAX_PS_STACK_DEPTH = 64;
const MAX_PS_LAYERS = 512;

export const AI_DEFAULT_GEOMETRY_LAYER = 'AI_Geometry';
export const AI_DEFAULT_TEXT_LAYER = 'AI_Text';

export interface AiImportOptions {
  /** Max chordal error in mm when adaptively flattening non-circular curves inside mixed paths (default 0.05 mm). */
  curveToleranceMm?: number;
  /** Detect circular Bezier curves and emit native CAD Circle / Arc / bulged Polyline entities (default true). */
  recognizeArcsAndCircles?: boolean;
  /** Default geometry layer name when no Illustrator layer is active (default 'AI_Geometry'). */
  defaultGeometryLayer?: string;
  /** Default text layer name when no Illustrator layer is active (default 'AI_Text'). */
  defaultTextLayer?: string;
}

export interface AiImportResult {
  doc: CadDocument;
  format: 'pdf-compatible' | 'legacy-postscript';
  artboardCount: number;
  vectorCount: number;
  circleCount: number;
  arcCount: number;
  splineCount: number;
  textCount: number;
  layers: string[];
  warnings: string[];
}

function bytesToLatin1(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
  }
  return parts.join('');
}

function isNonPdfCompatiblePlaceholder(rawTexts: readonly string[], entities: readonly CadEntity[], vectorCount: number): boolean {
  const parts: string[] = [...rawTexts];
  for (const e of entities) {
    if (e.type === 'text') parts.push(e.text);
  }
  const combined = parts.join(' ').replace(/\s+/g, ' ');
  if (/saved\s+without\s+pdf\s+content/i.test(combined)) return true;
  if (/without\s+pdf\s+content/i.test(combined) && /illustrator/i.test(combined)) return true;
  if (/create\s+pdf\s+compatible\s+file/i.test(combined) && vectorCount <= 4) return true;
  return false;
}

function countCurvePrimitives(entities: readonly CadEntity[]): {
  circleCount: number;
  arcCount: number;
  splineCount: number;
  textCount: number;
} {
  let circleCount = 0;
  let arcCount = 0;
  let splineCount = 0;
  let textCount = 0;
  for (const e of entities) {
    if (e.type === 'circle') circleCount++;
    else if (e.type === 'arc') arcCount++;
    else if (e.type === 'spline') splineCount++;
    else if (e.type === 'text') textCount++;
  }
  return { circleCount, arcCount, splineCount, textCount };
}

// ---------- LEGACY POSTSCRIPT .AI PARSER (Illustrator 3–8 / EPS-style) ----------

type PsToken =
  | { kind: 'num'; value: number }
  | { kind: 'str'; value: string }
  | { kind: 'name'; value: string }
  | { kind: 'arr'; value: PsToken[] }
  | { kind: 'op'; value: string };

interface PsGraphicsState {
  ctm: Matrix2D;
  strokeColor: string;
  fillColor: string;
  lineWidth: number;
  dash: number[];
}

function parseBoundingBoxLine(line: string): [number, number, number, number] | null {
  const m = /^%%(?:HiRes)?BoundingBox:\s*([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)\s+([+-]?\d+(?:\.\d+)?)/i.exec(
    line.trim(),
  );
  if (!m) return null;
  const nums = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if (nums.some((n) => !Number.isFinite(n))) return null;
  if (Math.abs(nums[2] - nums[0]) < 1e-6 || Math.abs(nums[3] - nums[1]) < 1e-6) return null;
  return nums as [number, number, number, number];
}

function extractPostScriptBoundingBox(lines: readonly string[]): [number, number, number, number] | null {
  let hiRes: [number, number, number, number] | null = null;
  let normal: [number, number, number, number] | null = null;
  // Scan header and trailer regions (bounded) so (atend) bounding boxes are picked up too
  const scanRange = (start: number, end: number) => {
    for (let i = start; i < end; i++) {
      const l = lines[i];
      if (!l.startsWith('%%')) continue;
      if (l.startsWith('%%HiResBoundingBox:')) {
        const b = parseBoundingBoxLine(l);
        if (b) hiRes = b;
      } else if (l.startsWith('%%BoundingBox:')) {
        const b = parseBoundingBoxLine(l);
        if (b) normal = b;
      }
    }
  };
  const headEnd = Math.min(lines.length, 300);
  scanRange(0, headEnd);
  if (lines.length > headEnd) {
    scanRange(Math.max(headEnd, lines.length - 300), lines.length);
  }
  return hiRes ?? normal;
}

/** Count PostScript `{` and `}` procedure delimiters outside literal strings `(...)` and `%` comments. */
function countPsCodeBraces(line: string): { open: number; close: number } {
  let open = 0;
  let close = 0;
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === '%') break;
    if (ch === '(') {
      i = decodePsLiteralString(line, i).nextPos;
      continue;
    }
    if (ch === '{') open++;
    else if (ch === '}') close++;
    i++;
  }
  return { open, close };
}

function decodePsLiteralString(src: string, startPos: number): { value: string; nextPos: number } {
  let pos = startPos + 1; // skip '('
  let depth = 1;
  let out = '';
  while (pos < src.length) {
    const ch = src[pos++];
    if (ch === '\\') {
      const next = src[pos++] ?? '';
      if (next >= '0' && next <= '7') {
        let oct = next;
        while (oct.length < 3 && pos < src.length && src[pos] >= '0' && src[pos] <= '7') {
          oct += src[pos++];
        }
        out += String.fromCharCode(parseInt(oct, 8) & 0xff);
      } else if (next === 'n') out += '\n';
      else if (next === 'r') out += '\r';
      else if (next === 't') out += '\t';
      else if (next === 'b') out += '\b';
      else if (next === 'f') out += '\f';
      else if (next === '\r') {
        if (src[pos] === '\n') pos++;
      } else if (next !== '\n') {
        out += next;
      }
    } else if (ch === '(') {
      depth++;
      out += ch;
    } else if (ch === ')') {
      if (--depth === 0) break;
      out += ch;
    } else {
      out += ch;
    }
  }
  return { value: out, nextPos: pos };
}

function tokenizePsLine(line: string, budget: { remainingOps: number }): PsToken[] {
  const tokens: PsToken[] = [];
  let pos = 0;
  const n = line.length;

  const isWs = (ch: string) => ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\0';
  const isDelim = (ch: string) =>
    ch === '(' || ch === ')' || ch === '<' || ch === '>' || ch === '[' || ch === ']' || ch === '{' || ch === '}' || ch === '/' || ch === '%';

  const readOne = (depth: number): PsToken | null => {
    while (pos < n && isWs(line[pos])) pos++;
    if (pos >= n) return null;
    const ch = line[pos];
    if (ch === '%') {
      pos = n;
      return null;
    }
    if (--budget.remainingOps < 0) {
      throw new Error(`Legacy PostScript .ai file exceeds operator safety budget (${MAX_PS_OPS} ops).`);
    }
    if (ch === '(') {
      const { value, nextPos } = decodePsLiteralString(line, pos);
      pos = nextPos;
      return { kind: 'str', value };
    }
    if (ch === '<') {
      const end = line.indexOf('>', pos + 1);
      const stop = end < 0 ? n : end;
      let hex = line.slice(pos + 1, stop).replace(/[^0-9a-fA-F]/g, '');
      if (hex.length % 2 === 1) hex += '0';
      let out = '';
      for (let i = 0; i < hex.length; i += 2) {
        out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
      }
      pos = stop + 1;
      return { kind: 'str', value: out };
    }
    if (ch === '{') {
      // Skip PostScript procedure block safely
      pos++;
      let braceDepth = 1;
      while (pos < n && braceDepth > 0) {
        const c = line[pos];
        if (c === '(') {
          pos = decodePsLiteralString(line, pos).nextPos;
          continue;
        }
        if (c === '{') braceDepth++;
        else if (c === '}') braceDepth--;
        pos++;
      }
      return null;
    }
    if (ch === '[') {
      pos++;
      const arr: PsToken[] = [];
      if (depth >= MAX_PS_STACK_DEPTH) {
        throw new Error(`Legacy PostScript .ai array nesting exceeds safety depth (${MAX_PS_STACK_DEPTH}).`);
      }
      while (pos < n) {
        while (pos < n && isWs(line[pos])) pos++;
        if (pos >= n) break;
        if (line[pos] === ']') {
          pos++;
          break;
        }
        if (line[pos] === '%') {
          pos = n;
          break;
        }
        const item = readOne(depth + 1);
        if (item) arr.push(item);
      }
      return { kind: 'arr', value: arr };
    }
    if (ch === '/') {
      pos++;
      const start = pos;
      while (pos < n && !isWs(line[pos]) && !isDelim(line[pos])) pos++;
      return { kind: 'name', value: line.slice(start, pos) };
    }
    if (isDelim(ch)) {
      pos++;
      return { kind: 'op', value: ch };
    }
    const start = pos;
    while (pos < n && !isWs(line[pos]) && !isDelim(line[pos])) pos++;
    const word = line.slice(start, pos);
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(word)) {
      const val = Number(word);
      if (Number.isFinite(val)) return { kind: 'num', value: val };
    }
    return { kind: 'op', value: word };
  };

  while (pos < n) {
    const tok = readOne(0);
    if (tok) tokens.push(tok);
  }
  return tokens;
}

function parseLegacyPostScriptAi(
  psText: string,
  fileName: string,
  options?: AiImportOptions,
): AiImportResult {
  const defaultGeomLayer = options?.defaultGeometryLayer ?? AI_DEFAULT_GEOMETRY_LAYER;
  const curveToleranceMm = options?.curveToleranceMm ?? DEFAULT_CURVE_TOLERANCE_MM;
  const recognizeArcsAndCircles = options?.recognizeArcsAndCircles ?? true;

  const lines = psText.split(/\r\n|\r|\n/);
  const bbox = extractPostScriptBoundingBox(lines);
  const x0 = bbox ? Math.min(bbox[0], bbox[2]) : 0;
  const y0 = bbox ? Math.min(bbox[1], bbox[3]) : 0;

  let gs: PsGraphicsState = {
    ctm: { a: PT_TO_MM, b: 0, c: 0, d: PT_TO_MM, e: -x0 * PT_TO_MM, f: -y0 * PT_TO_MM },
    strokeColor: '#000000',
    fillColor: '#000000',
    lineWidth: 1,
    dash: [],
  };
  const gsStack: PsGraphicsState[] = [];

  const entities: CadEntity[] = [];
  const warnings: string[] = [];
  const discoveredLayers = new Map<string, DiscoveredLayerInfo>();
  const budget = { remainingOps: MAX_PS_OPS };

  let activeLayer: string | null = null;
  let pendingLayerVisible = true;
  let pendingLayerColor: string | undefined;

  let paths: VectorSubPath[] = [];
  let current: VectorSubPath | null = null;
  let cursor: Point2D = { x: 0, y: 0 };
  let start: Point2D = { x: 0, y: 0 };

  let operands: PsToken[] = [];
  let sawUnsupportedBinary = false;
  let skipUntil: RegExp | null = null;
  let procBraceDepth = 0;

  const world = (p: Point2D) => matApply(gs.ctm, p);
  const numOperands = () => operands.filter((t): t is { kind: 'num'; value: number } => t.kind === 'num').map((t) => t.value);

  const pushEntity = (ent: CadEntity) => {
    if (entities.length >= MAX_PS_ENTITIES) {
      throw new Error(`Adobe Illustrator (.ai) geometry exceeds total entity budget (${MAX_PS_ENTITIES}).`);
    }
    entities.push(ent);
  };

  const moveTo = (p: Point2D) => {
    cursor = p;
    start = p;
    current = { segments: [], closed: false };
    paths.push(current);
  };
  const ensurePath = (): VectorSubPath => {
    if (!current) moveTo(cursor);
    return current!;
  };
  const lineTo = (p: Point2D) => {
    const path = ensurePath();
    path.segments.push({ kind: 'line', p0: world(cursor), p1: world(p) });
    cursor = p;
  };
  const curveTo = (c1: Point2D, c2: Point2D, end: Point2D) => {
    const path = ensurePath();
    path.segments.push({
      kind: 'cubic',
      p0: world(cursor),
      p1: world(c1),
      p2: world(c2),
      p3: world(end),
    });
    cursor = end;
  };
  const closePath = () => {
    if (current) {
      current.closed = true;
      current = null;
      cursor = start;
    }
  };

  const paint = (stroke: boolean, fill: boolean, closeAll: boolean) => {
    if (!stroke && !fill) {
      paths = [];
      current = null;
      return;
    }
    const color = stroke ? gs.strokeColor : gs.fillColor;
    // Skip white fill-only artboard backgrounds / opaque masks
    if (!stroke && color === '#ffffff') {
      paths = [];
      current = null;
      return;
    }
    // gs.ctm already includes PT_TO_MM, so det-scale converts PostScript points directly to mm
    const widthMm = stroke
      ? Math.round(gs.lineWidth * Math.sqrt(Math.abs(gs.ctm.a * gs.ctm.d - gs.ctm.b * gs.ctm.c)) * 100) / 100
      : 0;
    const targetLayer = activeLayer ?? defaultGeomLayer;
    if (activeLayer) {
      const info = discoveredLayers.get(activeLayer);
      if (info && !info.color) info.color = cadColor(color);
    }

    const effFill = fill && (!stroke || gs.fillColor !== '#ffffff');
    for (const path of paths) {
      const base: BaseEntityStyle = {
        id: createId(),
        layer: targetLayer,
        color: cadColor(color),
        linetype: stroke ? linetypeFromDash(gs.dash) : ('CONTINUOUS' as LinetypeName),
        lineweight: widthMm > 0 ? widthMm : -1,
        ltscale: 1,
        visible: true,
      };
      const ent = convertSubPathToCadEntity(path, base, closeAll || effFill, {
        curveToleranceMm,
        recognizeArcsAndCircles,
      });
      if (ent) pushEntity(ent);
    }
    paths = [];
    current = null;
  };

  const applyCustomCmyk = (nums: number[]): string | null => {
    if (nums.length < 4) return null;
    const tint = nums.length >= 5 ? Math.max(0, Math.min(1, 1 - nums[4])) : 1;
    // Illustrator `x`/`X`: c m y k (name) tint x (where tint 0 = full color, 1 = white)
    return componentsToHex([nums[0] * tint, nums[1] * tint, nums[2] * tint, nums[3] * tint]);
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    if (skipUntil) {
      if (skipUntil.test(trimmed)) skipUntil = null;
      continue;
    }

    if (trimmed.startsWith('%')) {
      if (/^%%BeginProlog\b/i.test(trimmed)) skipUntil = /^%%EndProlog\b/i;
      else if (/^%%BeginResource\b/i.test(trimmed)) skipUntil = /^%%EndResource\b/i;
      else if (/^%%BeginPreview\b/i.test(trimmed)) skipUntil = /^%%EndPreview\b/i;
      else if (/^%%BeginBinary\b/i.test(trimmed)) {
        sawUnsupportedBinary = true;
        skipUntil = /^%%EndBinary\b/i;
      } else if (/^%%BeginData\b/i.test(trimmed)) {
        sawUnsupportedBinary = true;
        skipUntil = /^%%EndData\b/i;
      } else if (/^%%BeginDocument\b/i.test(trimmed)) {
        skipUntil = /^%%EndDocument\b/i;
      } else if (/^%AI5_BeginLayer\b/i.test(trimmed)) {
        pendingLayerVisible = true;
        pendingLayerColor = undefined;
      } else if (/^%AI5_EndLayer\b/i.test(trimmed)) {
        activeLayer = null;
      } else if (/^%AI12_CompressedData\b/i.test(trimmed)) {
        sawUnsupportedBinary = true;
      }
      continue;
    }

    // Track multi-line PostScript procedure definitions `{ ... }` safely (ignoring braces inside strings/comments)
    const braces = countPsCodeBraces(trimmed);
    if (procBraceDepth > 0) {
      procBraceDepth = Math.max(0, procBraceDepth + braces.open - braces.close);
      continue;
    }
    if (braces.open > braces.close) {
      procBraceDepth = braces.open - braces.close;
      continue;
    }

    const lineTokens = tokenizePsLine(trimmed, budget);
    for (const tok of lineTokens) {
      if (tok.kind !== 'op') {
        operands.push(tok);
        continue;
      }
      const v = numOperands();
      switch (tok.value) {
        // AI5 layer metadata
        case 'Lb':
          if (v.length >= 1) pendingLayerVisible = v[0] !== 0;
          if (v.length >= 10) {
            pendingLayerColor = componentsToHex([v[7] / 255, v[8] / 255, v[9] / 255]) ?? undefined;
          }
          break;
        case 'Ln': {
          const strTok = operands.find((o): o is { kind: 'str'; value: string } => o.kind === 'str');
          const cleanName = strTok ? sanitizeCadLayerName(strTok.value) : '';
          if (cleanName) {
            activeLayer = cleanName;
            if (!discoveredLayers.has(cleanName) && discoveredLayers.size < MAX_PS_LAYERS) {
              discoveredLayers.set(cleanName, {
                name: cleanName,
                visible: pendingLayerVisible,
                color: pendingLayerColor ? cadColor(pendingLayerColor) : undefined,
              });
            }
          }
          break;
        }
        case 'LB':
          activeLayer = null;
          break;

        // Graphics state & transforms
        case 'gsave':
          if (gsStack.length >= MAX_PS_STACK_DEPTH) {
            throw new Error(`Legacy PostScript .ai graphics state stack exceeds depth limit (${MAX_PS_STACK_DEPTH}).`);
          }
          gsStack.push({ ...gs, dash: [...gs.dash] });
          break;
        case 'grestore':
          gs = gsStack.pop() ?? gs;
          break;
        case 'cm':
          if (v.length >= 6) {
            gs.ctm = matMultiply(gs.ctm, { a: v[0], b: v[1], c: v[2], d: v[3], e: v[4], f: v[5] });
          }
          break;
        case 'concat': {
          const arrTok = operands.find((o): o is { kind: 'arr'; value: PsToken[] } => o.kind === 'arr');
          if (arrTok) {
            const m = arrTok.value
              .filter((t): t is { kind: 'num'; value: number } => t.kind === 'num')
              .map((t) => t.value);
            if (m.length >= 6) {
              gs.ctm = matMultiply(gs.ctm, { a: m[0], b: m[1], c: m[2], d: m[3], e: m[4], f: m[5] });
            }
          }
          break;
        }
        case 'translate':
          if (v.length >= 2) {
            gs.ctm = matMultiply(gs.ctm, { a: 1, b: 0, c: 0, d: 1, e: v[0], f: v[1] });
          }
          break;
        case 'scale':
          if (v.length >= 2) {
            gs.ctm = matMultiply(gs.ctm, { a: v[0], b: 0, c: 0, d: v[1], e: 0, f: 0 });
          }
          break;
        case 'rotate':
          if (v.length >= 1) {
            const rad = (v[0] * Math.PI) / 180;
            const cos = Math.cos(rad);
            const sin = Math.sin(rad);
            gs.ctm = matMultiply(gs.ctm, { a: cos, b: sin, c: -sin, d: cos, e: 0, f: 0 });
          }
          break;
        case 'w':
        case 'setlinewidth':
          if (v.length >= 1 && v[0] >= 0) gs.lineWidth = v[0];
          break;
        case 'd':
        case 'setdash': {
          const arrTok = operands.find((o): o is { kind: 'arr'; value: PsToken[] } => o.kind === 'arr');
          gs.dash = arrTok
            ? arrTok.value.filter((t): t is { kind: 'num'; value: number } => t.kind === 'num').map((t) => t.value)
            : [];
          break;
        }

        // Colors (AI `g`/`k`/`rg` are fill-only; standard PostScript `setgray`/`setcmykcolor`/`setrgbcolor` set BOTH fill & stroke!)
        case 'g':
          if (v.length >= 1) gs.fillColor = componentsToHex([v[v.length - 1]]) ?? gs.fillColor;
          break;
        case 'setgray':
          if (v.length >= 1) {
            const hex = componentsToHex([v[v.length - 1]]);
            if (hex) {
              gs.fillColor = hex;
              gs.strokeColor = hex;
            }
          }
          break;
        case 'G':
          if (v.length >= 1) gs.strokeColor = componentsToHex([v[v.length - 1]]) ?? gs.strokeColor;
          break;
        case 'k':
          if (v.length >= 4) gs.fillColor = componentsToHex(v.slice(-4)) ?? gs.fillColor;
          break;
        case 'setcmykcolor':
          if (v.length >= 4) {
            const hex = componentsToHex(v.slice(-4));
            if (hex) {
              gs.fillColor = hex;
              gs.strokeColor = hex;
            }
          }
          break;
        case 'K':
          if (v.length >= 4) gs.strokeColor = componentsToHex(v.slice(-4)) ?? gs.strokeColor;
          break;
        case 'rg':
        case 'Xa':
          if (v.length >= 3) gs.fillColor = componentsToHex(v.slice(-3)) ?? gs.fillColor;
          break;
        case 'setrgbcolor':
          if (v.length >= 3) {
            const hex = componentsToHex(v.slice(-3));
            if (hex) {
              gs.fillColor = hex;
              gs.strokeColor = hex;
            }
          }
          break;
        case 'RG':
        case 'XA':
          if (v.length >= 3) gs.strokeColor = componentsToHex(v.slice(-3)) ?? gs.strokeColor;
          break;
        case 'x':
          gs.fillColor = applyCustomCmyk(v) ?? gs.fillColor;
          break;
        case 'X':
          gs.strokeColor = applyCustomCmyk(v) ?? gs.strokeColor;
          break;

        // Path construction (AI lowercase = smooth point, uppercase = corner point — identical geometry)
        case 'm':
        case 'moveto':
          if (v.length >= 2) moveTo({ x: v[v.length - 2], y: v[v.length - 1] });
          break;
        case 'l':
        case 'L':
        case 'lineto':
          if (v.length >= 2) lineTo({ x: v[v.length - 2], y: v[v.length - 1] });
          break;
        case 'c':
        case 'C':
        case 'curveto':
          if (v.length >= 6) {
            const k = v.length - 6;
            curveTo({ x: v[k], y: v[k + 1] }, { x: v[k + 2], y: v[k + 3] }, { x: v[k + 4], y: v[k + 5] });
          }
          break;
        case 'v':
        case 'V':
          if (v.length >= 4) {
            const k = v.length - 4;
            curveTo(cursor, { x: v[k], y: v[k + 1] }, { x: v[k + 2], y: v[k + 3] });
          }
          break;
        case 'y':
        case 'Y':
          if (v.length >= 4) {
            const k = v.length - 4;
            curveTo({ x: v[k], y: v[k + 1] }, { x: v[k + 2], y: v[k + 3] }, { x: v[k + 2], y: v[k + 3] });
          }
          break;
        case 're':
          if (v.length >= 4) {
            const [rx, ry, rw, rh] = v.slice(-4);
            moveTo({ x: rx, y: ry });
            lineTo({ x: rx + rw, y: ry });
            lineTo({ x: rx + rw, y: ry + rh });
            lineTo({ x: rx, y: ry + rh });
            closePath();
          }
          break;
        case 'h':
        case 'closepath':
          closePath();
          break;

        // Path painting & clipping
        case 'S':
        case 'stroke':
          paint(true, false, false);
          break;
        case 's':
          paint(true, false, true);
          break;
        case 'F':
        case 'f':
        case 'fill':
        case 'eofill':
          paint(false, true, true);
          break;
        case 'B':
          paint(true, true, false);
          break;
        case 'b':
          paint(true, true, true);
          break;
        case 'N':
        case 'n':
        case 'newpath':
          paint(false, false, false);
          break;
        case 'W':
        case 'clip':
        case 'eoclip':
        case 'u':
        case 'U':
        case '*u':
        case '*U':
        case 'q':
        case 'Q':
          // Group / compound path / clipping delimiters — no-op on vector output
          break;
      }
      operands = [];
    }
  }

  if (entities.length === 0) {
    if (sawUnsupportedBinary) {
      throw new Error(
        'This legacy Adobe Illustrator (.ai) file uses unsupported binary or compressed PostScript streams. Re-save it in Adobe Illustrator with "Create PDF Compatible File" enabled, or export as SVG / DXF.',
      );
    }
    throw new Error(
      'No editable vector paths were found in this legacy PostScript .ai file. Re-save it in Adobe Illustrator with "Create PDF Compatible File" enabled, or export as SVG / DXF.',
    );
  }

  const doc = createBlankDocument(fileName.replace(/\.ai$/i, '') || 'Imported', 'mm');
  const makeLayer = (name: string, description: string, color = '#e6edf3', visible = true): Layer => ({
    name,
    color,
    linetype: 'CONTINUOUS',
    lineweight: 0.25,
    visible,
    frozen: false,
    locked: false,
    printable: true,
    description,
  });

  const existing = new Set(doc.layers.map((l) => l.name));
  const usedLayers = new Set(entities.map((e) => e.layer));
  const createdLayers: string[] = [];

  for (const info of discoveredLayers.values()) {
    if (!existing.has(info.name)) {
      doc.layers.push(makeLayer(info.name, 'Imported Illustrator layer (AI5 PostScript)', info.color ?? '#e6edf3', info.visible));
      existing.add(info.name);
      createdLayers.push(info.name);
    }
  }
  if ((usedLayers.has(defaultGeomLayer) || createdLayers.length === 0) && !existing.has(defaultGeomLayer)) {
    doc.layers.push(makeLayer(defaultGeomLayer, 'Imported Illustrator vector geometry'));
    existing.add(defaultGeomLayer);
    createdLayers.push(defaultGeomLayer);
  }

  doc.currentLayer = '0';
  doc.entities = entities;

  const bb = documentBBox(doc);
  if (isBBoxValid(bb)) {
    const center = bboxCenter(bb);
    const size = bboxSize(bb);
    doc.camera = { x: center.x, y: center.y, zoom: Math.min(900 / Math.max(1, size.width), 600 / Math.max(1, size.height)) };
  }

  if (sawUnsupportedBinary) {
    warnings.push('Skipped embedded binary/preview PostScript block(s); verify imported vector contours.');
  }

  const counts = countCurvePrimitives(entities);
  return {
    doc,
    format: 'legacy-postscript',
    artboardCount: 1,
    vectorCount: entities.length - counts.textCount,
    circleCount: counts.circleCount,
    arcCount: counts.arcCount,
    splineCount: counts.splineCount,
    textCount: counts.textCount,
    layers: createdLayers,
    warnings,
  };
}

// ---------- PUBLIC ENTRY POINT ----------

/**
 * Import an Adobe Illustrator (`.ai`) file into an editable millimetres `CadDocument`.
 * Handles both modern PDF-compatible `.ai` files (with OCG layers, circles/arcs, NURBS splines,
 * multi-artboard layout, and text) and legacy PostScript `.ai` files (Illustrator 3–8 / EPS-wrapped).
 */
export async function importAiToCadDocument(
  aiData: ArrayBuffer | Uint8Array,
  fileName = 'Imported.ai',
  options?: AiImportOptions,
): Promise<AiImportResult> {
  const bytes = aiData instanceof Uint8Array ? aiData : new Uint8Array(aiData);
  if (bytes.byteLength === 0) {
    throw new Error('Adobe Illustrator (.ai) file is empty.');
  }
  if (bytes.byteLength > MAX_AI_INPUT_BYTES) {
    throw new Error(
      `Adobe Illustrator (.ai) file exceeds safety size limit (${Math.round(MAX_AI_INPUT_BYTES / (1024 * 1024))} MiB).`,
    );
  }

  // 1. Check DOS EPS binary wrapper header (0xC5 0xD0 0xD3 0xC6) wrapping legacy PostScript .ai
  if (
    bytes.byteLength >= 30 &&
    bytes[0] === 0xc5 &&
    bytes[1] === 0xd0 &&
    bytes[2] === 0xd3 &&
    bytes[3] === 0xc6
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const psStart = view.getUint32(4, true);
    const psLen = view.getUint32(8, true);
    if (psStart >= 30 && psLen > 0 && psStart + psLen <= bytes.byteLength) {
      const psSlice = bytes.subarray(psStart, psStart + psLen);
      return parseLegacyPostScriptAi(bytesToLatin1(psSlice), fileName, options);
    }
    throw new Error(
      'Malformed DOS EPS header in Adobe Illustrator (.ai) file. Re-save with "Create PDF Compatible File" enabled or export as SVG / DXF.',
    );
  }

  const head = bytesToLatin1(bytes.subarray(0, Math.min(1024, bytes.byteLength)));

  // 2. Modern PDF-compatible .ai (Illustrator CS+)
  if (head.includes('%PDF-')) {
    const res = await importPdfToCadDocument(bytes, fileName, {
      outlinesOnly: true,
      retainHiddenLayers: true,
      curveToleranceMm: options?.curveToleranceMm ?? DEFAULT_CURVE_TOLERANCE_MM,
      recognizeArcsAndCircles: options?.recognizeArcsAndCircles ?? true,
      defaultGeometryLayer: options?.defaultGeometryLayer ?? AI_DEFAULT_GEOMETRY_LAYER,
      defaultTextLayer: options?.defaultTextLayer ?? AI_DEFAULT_TEXT_LAYER,
      stripExtensionRe: /\.ai$/i,
    });

    if (isNonPdfCompatiblePlaceholder(res.rawTexts, res.doc.entities, res.vectorCount)) {
      throw new Error(
        'This Adobe Illustrator (.ai) file was saved without PDF-compatible content. Open it in Adobe Illustrator and re-save with "Create PDF Compatible File" enabled (File -> Save As -> Illustrator Options), or export as SVG / DXF.',
      );
    }

    const warnings: string[] = [];
    if (res.vectorCount === 0 && res.textCount === 0) {
      warnings.push(
        'No editable vector paths or text were found in this .ai file (it may contain only raster artwork or unsupported effects).',
      );
    }

    const counts = countCurvePrimitives(res.doc.entities);
    return {
      doc: res.doc,
      format: 'pdf-compatible',
      artboardCount: res.pageCount,
      vectorCount: res.vectorCount,
      circleCount: counts.circleCount,
      arcCount: counts.arcCount,
      splineCount: counts.splineCount,
      textCount: res.textCount,
      layers: res.layers,
      warnings,
    };
  }

  // 3. Legacy PostScript .ai (Illustrator 3–8 / EPS-style)
  if (head.includes('%!PS-Adobe') || head.trimStart().startsWith('%!PS')) {
    return parseLegacyPostScriptAi(bytesToLatin1(bytes), fileName, options);
  }

  throw new Error(
    'Unrecognized or unsupported Adobe Illustrator (.ai) file format (expected PDF-compatible %PDF or legacy PostScript %!PS-Adobe header). Re-save in Illustrator with "Create PDF Compatible File" enabled, or export as SVG / DXF.',
  );
}
