import { bulgeToArc, Point2D, pt, sampleArc } from '@geom/index';
import type { PolylineEntity, TextEntity } from './types';
import { createId } from './entityOps';

/**
 * FR-023: Single-line CAD Stroke Font Engine (SHX / LFF compatible) for CNC engraving & classic CAD drafting.
 * Supports built-in `simplex`, `romans`, `iso`, and `gothic` stroke families plus runtime `.LFF` font parsing
 * (including arc bulges `A<bulge>`, `Cxxxx` glyph copy directives, and variable-length Unicode codepoints).
 */

export type StrokeFontFamily = 'simplex' | 'romans' | 'iso' | 'gothic';

export interface StrokeGlyph {
  strokes: Point2D[][]; // Normalized coordinates: X in [0..1], Y in [0..1] (Y-up)
  advance: number;      // Glyph body width excluding inter-letter spacing
}

export interface ParsedStrokeFont {
  name: string;
  letterSpacing: number;
  wordSpacing: number;
  glyphs: Record<string, StrokeGlyph>;
}

// Compact 6x6 vector glyph table (Y=0 bottom, Y=6 top), slash separates strokes
const SIMPLEX_RAW: Record<string, string> = {
  A: '00 36 60/12 52',
  B: '00 06 46 55 54 43 03/43 52 51 40 00',
  C: '65 56 16 05 01 10 50 61',
  D: '00 06 46 64 62 40 00',
  E: '66 06 00 60/03 43',
  F: '66 06 00/03 43',
  G: '65 56 16 05 01 10 50 61 63 33',
  H: '00 06/60 66/03 63',
  I: '16 56/36 30/10 50',
  J: '66 61 50 10 01',
  K: '00 06/66 03 60',
  L: '06 00 60',
  M: '00 06 33 66 60',
  N: '00 06 60 66',
  O: '16 56 65 61 50 10 01 05 16',
  P: '00 06 46 65 64 43 03',
  Q: '16 56 65 61 50 10 01 05 16/42 60',
  R: '00 06 46 65 64 43 03/33 60',
  S: '65 56 16 05 04 13 53 62 61 50 10 01',
  T: '06 66/36 30',
  U: '06 01 10 50 61 66',
  V: '06 30 66',
  W: '06 10 33 50 66',
  X: '06 60/66 00',
  Y: '06 33 66/33 30',
  Z: '06 66 00 60',
  '0': '16 56 65 61 50 10 01 05 16/11 55',
  '1': '25 36 30/10 50',
  '2': '05 16 56 65 64 00 60',
  '3': '05 16 56 65 64 53 33/53 62 61 50 10 01',
  '4': '50 56 02 62',
  '5': '66 06 04 54 63 61 50 10 01',
  '6': '56 16 05 01 10 50 61 62 53 03',
  '7': '06 66 20',
  '8': '13 04 05 16 56 65 64 53 13/13 02 01 10 50 61 62 53',
  '9': '63 13 04 05 16 56 65 61 50 10',
  '-': '13 53',
  '+': '13 53/31 35',
  '.': '30 31',
  ',': '31 20',
  ':': '34 35/31 32',
  '/': '00 66',
  '(': '46 25 21 40',
  ')': '26 45 41 20',
  '[': '56 26 20 50',
  ']': '16 46 40 10',
  '=': '14 54/12 52',
  '_': '00 60',
  '%': '00 66/05 25 26 06 05/40 60 61 41 40',
  '#': '20 26/40 46/02 62/04 64',
  '@': '52 41 21 12 14 25 55 64 62 51 42 44 24 22 42',
  '*': '11 55/15 51/30 36',
  '²': '25 36 56 65 23 63',
  '³': '26 56 65 44 63 52 22',
  'Æ': '00 36 30 60/12 32/36 66/33 53',
  'Ø': '16 56 65 61 50 10 01 05 16/00 66',
  'Å': '00 35 60/12 52/26 46 35',
  '°': '26 46 44 24 26',
  '±': '14 54/32 36/11 51',
};

function decodeRawGlyph(spec: string, italicSkew = 0, widthScale = 1): StrokeGlyph {
  let maxX = 0;
  const strokes = spec.split('/').map((part) =>
    part
      .trim()
      .split(/\s+/)
      .map((pair) => {
        const y = Number(pair[1]) / 6;
        const x = (Number(pair[0]) / 6) * widthScale + y * italicSkew;
        if (x > maxX) maxX = x;
        return pt(x, y);
      }),
  );
  return { strokes, advance: Math.max(0.5, maxX) };
}

function addRomanSerifs(glyph: StrokeGlyph): StrokeGlyph {
  const serifLen = 0.08;
  const extra: Point2D[][] = [];
  for (const stroke of glyph.strokes) {
    if (stroke.length < 2) continue;
    const endpoints = [stroke[0], stroke[stroke.length - 1]];
    for (const ep of endpoints) {
      if (ep.y <= 0.02 || ep.y >= 0.98) {
        extra.push([pt(ep.x - serifLen, ep.y), pt(ep.x + serifLen, ep.y)]);
      }
    }
  }
  return {
    strokes: [...glyph.strokes, ...extra],
    advance: glyph.advance + 0.04,
  };
}

const FONT_CACHE = new Map<string, ParsedStrokeFont>();

export function getBuiltInStrokeFont(family: StrokeFontFamily): ParsedStrokeFont {
  const cached = FONT_CACHE.get(family);
  if (cached) return cached;
  const skew = family === 'iso' ? 0.18 : 0;
  const widthScale = family === 'romans' ? 0.92 : family === 'iso' ? 0.95 : 1.0;
  const spacing = family === 'romans' ? 0.28 : family === 'gothic' ? 0.22 : family === 'iso' ? 0.26 : 0.25;
  const glyphs: Record<string, StrokeGlyph> = {};
  for (const [ch, spec] of Object.entries(SIMPLEX_RAW)) {
    const g = decodeRawGlyph(spec, skew, widthScale);
    if (family === 'gothic') {
      // Double-stroke bold gothic aesthetic
      const offsetStrokes = g.strokes.map((s) => s.map((p) => pt(p.x + 0.06, p.y)));
      glyphs[ch] = { strokes: [...g.strokes, ...offsetStrokes], advance: g.advance + 0.08 };
    } else if (family === 'romans') {
      glyphs[ch] = addRomanSerifs(g);
    } else {
      glyphs[ch] = g;
    }
  }
  const font: ParsedStrokeFont = {
    name: family,
    letterSpacing: spacing,
    wordSpacing: 0.75,
    glyphs,
  };
  FONT_CACHE.set(family, font);
  return font;
}

/**
 * FR-023: Parse a standard LibreCAD `.LFF` stroke font file into a `ParsedStrokeFont`.
 * Supports `# LetterSpacing`, `# WordSpacing`, variable-length hex codepoints (`[0041]` / `[41]`),
 * `Cxxxx` glyph copy directives, and `.LFF` arc bulge tokens (`x,y,A<bulge>`).
 */
export function parseLffFont(lffText: string, name = 'custom_lff'): ParsedStrokeFont {
  let letterSpacing = 0.25;
  let wordSpacing = 0.75;
  const rawGlyphs = new Map<string, Point2D[][]>();
  const copyRefs = new Map<string, string[]>();
  let activeChar: string | null = null;
  let activeStrokes: Point2D[][] = [];
  let maxCoord = 9; // typical LFF cap height ~9 units

  const flush = () => {
    if (activeChar && activeStrokes.length > 0) {
      rawGlyphs.set(activeChar, activeStrokes);
    }
    activeChar = null;
    activeStrokes = [];
  };

  for (const raw of lffText.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const mLetter = /^#\s*LetterSpacing\s*:\s*([0-9.]+)/i.exec(line);
      if (mLetter) letterSpacing = Number(mLetter[1]) / maxCoord;
      const mWord = /^#\s*WordSpacing\s*:\s*([0-9.]+)/i.exec(line);
      if (mWord) wordSpacing = Number(mWord[1]) / maxCoord;
      continue;
    }
    const header = /^\[([0-9a-fA-F]{1,6})\]/.exec(line);
    if (header) {
      flush();
      const cp = parseInt(header[1], 16);
      if (Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff) {
        activeChar = String.fromCodePoint(cp);
      }
      continue;
    }
    if (!activeChar) continue;

    // LFF glyph copy directive: e.g. `C0041` copies strokes from U+0041
    const copyMatch = /^C([0-9a-fA-F]{1,6})$/i.exec(line);
    if (copyMatch) {
      const refCp = parseInt(copyMatch[1], 16);
      if (Number.isFinite(refCp) && refCp >= 0 && refCp <= 0x10ffff) {
        const refCh = String.fromCodePoint(refCp);
        const list = copyRefs.get(activeChar) ?? [];
        list.push(refCh);
        copyRefs.set(activeChar, list);
      }
      continue;
    }

    const pts: Point2D[] = [];
    for (const tok of line.split(';')) {
      const clean = tok.trim();
      if (!clean) continue;
      const coords = clean.split(',');
      const x = Number(coords[0]);
      const y = Number(coords[1]);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const nextPt = pt(x, y);
      // Optional 3rd field `A<bulge>` specifies circular arc bulge from previous point to nextPt
      const bulgeTok = coords[2]?.trim();
      if (bulgeTok && /^A/i.test(bulgeTok) && pts.length > 0) {
        const bulge = Number(bulgeTok.slice(1));
        if (Number.isFinite(bulge) && Math.abs(bulge) > 1e-6) {
          const prev = pts[pts.length - 1];
          const arc = bulgeToArc(prev, nextPt, bulge);
          if (arc) {
            const sampled = sampleArc(arc, undefined, 12);
            for (let s = 1; s < sampled.length; s++) pts.push(sampled[s]);
            continue;
          }
        }
      }
      pts.push(nextPt);
    }
    if (pts.length >= 2) activeStrokes.push(pts);
  }
  flush();

  // Resolve Cxxxx copy directives (with cycle guard)
  const resolveRaw = (ch: string, seen = new Set<string>()): Point2D[][] => {
    if (seen.has(ch)) return [];
    seen.add(ch);
    const own = rawGlyphs.get(ch) ?? [];
    const refs = copyRefs.get(ch) ?? [];
    const combined: Point2D[][] = [...own];
    for (const r of refs) {
      combined.push(...resolveRaw(r, seen));
    }
    return combined;
  };

  const allKeys = new Set<string>([...rawGlyphs.keys(), ...copyRefs.keys()]);
  const glyphs: Record<string, StrokeGlyph> = {};
  for (const ch of allKeys) {
    const strokes = resolveRaw(ch);
    if (strokes.length === 0) continue;
    let maxX = 0;
    const norm = strokes.map((s) =>
      s.map((p) => {
        const nx = p.x / maxCoord;
        const ny = p.y / maxCoord;
        if (nx > maxX) maxX = nx;
        return pt(nx, ny);
      }),
    );
    glyphs[ch] = { strokes: norm, advance: Math.max(0.35, maxX) };
  }

  return { name, letterSpacing, wordSpacing, glyphs };
}

/**
 * FR-023: Convert text into single-line engraving strokes (world coordinates) using any built-in or parsed LFF font.
 */
/** Characters of `text` (other than whitespace) that the built-in stroke font cannot draw, without duplicates. */
export function missingStrokeFontGlyphs(text: string, family: StrokeFontFamily): string[] {
  const font = getBuiltInStrokeFont(family);
  const missing = new Set<string>();
  for (const ch of Array.from(text)) {
    if (/\s/.test(ch)) continue;
    if (!font.glyphs[ch] && !font.glyphs[ch.toUpperCase()]) missing.add(ch);
  }
  return [...missing];
}

export function layoutStrokeTextSegments(
  text: string,
  position: Point2D,
  height: number,
  rotation = 0,
  fontOrFamily: StrokeFontFamily | ParsedStrokeFont = 'simplex',
  widthFactor = 1,
  align: 'left' | 'center' | 'right' = 'left',
): Point2D[][] {
  const font = typeof fontOrFamily === 'string' ? getBuiltInStrokeFont(fontOrFamily) : fontOrFamily;
  const h = Math.max(1e-4, height);
  const wf = Math.max(0.1, widthFactor);
  const cs = Math.cos(rotation);
  const sn = Math.sin(rotation);
  const lines = text.split('\n');
  const out: Point2D[][] = [];

  lines.forEach((lineStr, rowIdx) => {
    const chars = [...lineStr];
    const advances = chars.map((ch, idx) => {
      if (ch === ' ') return font.wordSpacing * h * wf;
      const g = font.glyphs[ch] ?? font.glyphs[ch.toUpperCase()];
      const bodyW = g ? g.advance : 0.8;
      const gap = idx < chars.length - 1 && chars[idx + 1] !== ' ' ? font.letterSpacing : 0;
      return (bodyW + gap) * h * wf;
    });
    const totalW = advances.reduce((a, b) => a + b, 0);
    let cursorX = align === 'center' ? -totalW / 2 : align === 'right' ? -totalW : 0;
    const baseY = -rowIdx * h * 1.35;

    chars.forEach((ch, idx) => {
      const adv = advances[idx];
      if (ch !== ' ') {
        const g = font.glyphs[ch] ?? font.glyphs[ch.toUpperCase()];
        if (g) {
          for (const stroke of g.strokes) {
            out.push(
              stroke.map((p) => {
                const lx = cursorX + p.x * h * wf;
                const ly = baseY + p.y * h;
                return pt(position.x + lx * cs - ly * sn, position.y + lx * sn + ly * cs);
              }),
            );
          }
        }
      }
      cursorX += adv;
    });
  });

  return out;
}

export function explodeStrokeTextToPolylines(
  entity: TextEntity,
  fontOrFamily: StrokeFontFamily | ParsedStrokeFont = 'simplex',
  overrideText?: string,
): PolylineEntity[] {
  const strokes = layoutStrokeTextSegments(
    overrideText ?? entity.text,
    entity.position,
    entity.height,
    entity.rotation,
    fontOrFamily,
    entity.widthFactor ?? 1,
    entity.align,
  );
  return strokes.map((pts) => ({
    id: createId(),
    type: 'polyline',
    layer: entity.layer,
    color: entity.color,
    linetype: entity.linetype,
    lineweight: entity.lineweight,
    ltscale: entity.ltscale,
    visible: true,
    vertices: pts.map((p) => ({ x: p.x, y: p.y })),
    closed: false,
  }));
}
