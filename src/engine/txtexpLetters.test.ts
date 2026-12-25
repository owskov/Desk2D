import { describe, expect, it } from 'vitest';
import { pt } from '@geom/index';
import {
  createBlankDocument,
  engravingLetterFit,
  explodeTextToPolylines,
  makeBaseProps,
  missingStrokeGlyphs,
  TEXT_DISPLAY_FONT_SCALE,
  type CadDocument,
  type CadEntity,
  type MTextEntity,
  type TextEntity,
} from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { exportDocumentToSvg } from '@export/index';
import { startCommand } from './commandRunner';

/**
 * Answer key for TXTEXP: every letter of the 13 app languages, capitals and small letters, as written.
 * Chinese has no Latin letters; it must be refused with the characters named.
 */
const FACIT: Record<string, { upper: string; lower: string }> = {
  en: { upper: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', lower: 'abcdefghijklmnopqrstuvwxyz' },
  da: { upper: 'ÆØÅÉ', lower: 'æøåé' },
  no: { upper: 'ÆØÅÉÈÊÓÒÔ', lower: 'æøåéèêóòô' },
  sv: { upper: 'ÅÄÖÉ', lower: 'åäöé' },
  de: { upper: 'ÄÖÜẞ', lower: 'äöüß' },
  nl: { upper: 'ÁÉÍÓÚÀÈÊËÏÖÜ', lower: 'áéíóúàèêëïöü' },
  fr: { upper: 'ÀÂÆÇÉÈÊËÎÏÔŒÙÛÜŸ', lower: 'àâæçéèêëîïôœùûüÿ' },
  es: { upper: 'ÁÉÍÑÓÚÜ', lower: 'áéíñóúü' },
  pt: { upper: 'ÁÂÃÀÇÉÊÍÓÔÕÚ', lower: 'áâãàçéêíóôõú' },
  it: { upper: 'ÀÈÉÌÍÎÒÓÙÚ', lower: 'àèéìíîòóùú' },
  pl: { upper: 'ĄĆĘŁŃÓŚŹŻ', lower: 'ąćęłńóśźż' },
  tr: { upper: 'ÇĞIİÖŞÜÂÎÛ', lower: 'çğıiöşüâîû' },
};

const H = 10;
const doc0 = (): CadDocument => createBlankDocument('Facit', 'mm');
const text = (value: string, extra: Partial<TextEntity> = {}): TextEntity => ({
  ...makeBaseProps(doc0()), id: 't', type: 'text', text: value, position: pt(0, 0), height: H, rotation: 0, align: 'left', ...extra,
});
const strokes = (value: string, extra: Partial<TextEntity> = {}) =>
  explodeTextToPolylines(text(value, extra)).map((s) => s.vertices.map((p) => ({ x: +p.x.toFixed(6), y: +p.y.toFixed(6) })));
const key = (value: string) => JSON.stringify(strokes(value));
const ys = (value: string) => strokes(value).flat().map((p) => p.y);
/** Strokes that the accented letter adds to its base letter. */
const added = (accented: string, base: string) => {
  const own = new Set(strokes(base).map((s) => JSON.stringify(s)));
  return strokes(accented).filter((s) => !own.has(JSON.stringify(s)));
};

describe('TXTEXP facit: the letters of all 13 languages', () => {
  const all = Object.values(FACIT).flatMap(({ upper, lower }) => [...upper, ...lower]);

  for (const [lang, { upper, lower }] of Object.entries(FACIT)) {
    it(`${lang}: draws every capital and small letter`, () => {
      expect(missingStrokeGlyphs(upper + lower)).toEqual([]);
      for (const ch of upper + lower) expect(strokes(ch).length, ch).toBeGreaterThan(0);
    });
  }

  it('draws no two different letters with the same strokes', () => {
    const seen = new Map<string, string>();
    for (const ch of new Set(all)) {
      const k = key(ch);
      expect(seen.get(k), `${ch} looks like ${seen.get(k)}`).toBeUndefined();
      seen.set(k, ch);
    }
  });

  it('makes small letters small instead of silent capitals', () => {
    for (const { upper, lower } of Object.values(FACIT)) {
      [...upper].forEach((u, i) => expect(key(lower[i]), `${lower[i]} vs ${u}`).not.toBe(key(u)));
    }
    for (const ch of 'acemnorsuvwxz') expect(Math.max(...ys(ch)), ch).toBeLessThan(0.8 * H);
    for (const ch of 'gjpqy') expect(Math.min(...ys(ch)), ch).toBeLessThan(0);
    for (const ch of 'bdfhklt') expect(Math.max(...ys(ch)), ch).toBeGreaterThan(0.8 * H);
  });

  it('draws acute and grave as clear opposite slants above the letter', () => {
    const slope = (accented: string, base: string) => {
      const mark = added(accented, base);
      expect(mark.length, accented).toBe(1);
      const [a, b] = [mark[0][0], mark[0][mark[0].length - 1]];
      const [lo, hi] = a.y < b.y ? [a, b] : [b, a];
      expect(Math.min(lo.y, hi.y), `${accented} mark sits above ${base}`).toBeGreaterThan(Math.max(...ys(base)));
      // Clearly slanted: at least 40 degrees away from vertical.
      expect(Math.abs(hi.x - lo.x) / Math.abs(hi.y - lo.y), accented).toBeGreaterThan(Math.tan((40 * Math.PI) / 180));
      return Math.sign(hi.x - lo.x);
    };
    for (const [base, acute, grave] of [['E', 'É', 'È'], ['A', 'Á', 'À'], ['O', 'Ó', 'Ò'], ['U', 'Ú', 'Ù'], ['I', 'Í', 'Ì'], ['e', 'é', 'è'], ['a', 'á', 'à']]) {
      expect(slope(acute, base), acute).toBe(1);
      expect(slope(grave, base), grave).toBe(-1);
    }
    expect(slope('Ó', 'O')).toBe(1);
    expect(slope('Ú', 'U')).toBe(1);
  });

  it('keeps accented capitals as tall as plain capitals', () => {
    for (const [plain, accented] of [['E', 'É'], ['A', 'Å'], ['O', 'Ö'], ['U', 'Ü'], ['A', 'Ä'], ['C', 'Ç']]) {
      const base = ys(plain);
      const own = new Set(strokes(plain).map((s) => JSON.stringify(s)));
      const body = strokes(accented).filter((s) => own.has(JSON.stringify(s)));
      expect(body.length, accented).toBe(strokes(plain).length);
      expect(Math.max(...base)).toBe(H);
    }
  });

  it('writes Tél. as T, small é, l and a full stop', () => {
    expect(key('Tél.')).not.toBe(key('TÉL.'));
    expect(key('Tél.')).not.toBe(key('TÈL.'));
    expect(missingStrokeGlyphs('Tél.')).toEqual([]);
  });

  it('refuses Chinese and symbols outside the font by name and leaves the drawing unchanged', () => {
    expect(missingStrokeGlyphs('标牌 A€')).toEqual(['标', '牌', '€']);
    const doc = doc0();
    doc.entities.push({ ...text('标牌 A'), id: 'zh' } as CadEntity);
    const before = JSON.stringify(doc);
    const res = startCommand('TXTEXP', doc, new Set(['zh']));
    expect(res.docPatch).toBeUndefined();
    expect(res.logs?.join(' ')).toMatch(/"标", "牌"/);
    expect(JSON.stringify(doc)).toBe(before);
  });
});

describe('TXTEXP places the strokes where the text is shown', () => {
  const bounds = (pts: { x: number; y: number }[]) => ({
    minX: Math.min(...pts.map((p) => p.x)), maxX: Math.max(...pts.map((p) => p.x)),
    minY: Math.min(...pts.map((p) => p.y)), maxY: Math.max(...pts.map((p) => p.y)),
  });

  it('applies the width factor and the oblique angle like the text display', () => {
    const plain = bounds(strokes('HE').flat());
    const wide = bounds(strokes('HE', { widthFactor: 2 }).flat());
    expect(wide.maxX - wide.minX).toBeCloseTo(2 * (plain.maxX - plain.minX), 6);
    const upright = strokes('H');
    strokes('H', { obliqueDeg: 15 }).forEach((s, i) => s.forEach((p, j) => {
      expect(p.y).toBeCloseTo(upright[i][j].y, 6);
      expect(p.x - upright[i][j].x).toBeCloseTo(Math.tan((15 * Math.PI) / 180) * p.y, 5);
    }));
  });

  it('turns with the text and keeps the insertion point', () => {
    const flat = strokes('Té', { position: pt(5, 7) });
    const turned = strokes('Té', { position: pt(5, 7), rotation: Math.PI / 2 });
    flat.forEach((s, i) => s.forEach((p, j) => {
      expect(turned[i][j].x).toBeCloseTo(5 - (p.y - 7), 6);
      expect(turned[i][j].y).toBeCloseTo(7 + (p.x - 5), 6);
    }));
  });

  it('puts MTEXT lines on the baselines they are shown on and spaces them as shown', () => {
    const m: MTextEntity = {
      ...makeBaseProps(doc0()), id: 'm', type: 'mtext', text: 'AB\nCD', position: pt(0, 100), height: H, width: 100, rotation: 0, lineSpacing: 1.35,
    };
    const out = explodeTextToPolylines(m).map((s) => s.vertices);
    const first = bounds(out.slice(0, strokes('AB').length).flat());
    const second = bounds(out.slice(strokes('AB').length).flat());
    // Capitals hang from the corner: the first baseline is one text height under it, the next 5/3 x height lower.
    expect(first.minY).toBeCloseTo(100 - H, 6);
    expect(first.maxY - first.minY).toBeCloseTo(H, 6);
    expect(first.minY - second.minY).toBeCloseTo((H * 5) / 3, 6);
  });
});

describe('TXTEXP keeps the width of the shown text (K2)', () => {
  const inkX = (value: string, extra: Partial<TextEntity> = {}) => strokes(value, extra).flat().map((p) => p.x);
  // Width of the shown text: display font size 1.15 x height, advance widths of the Windows UI font.
  const SHOWN = 11.11 * TEXT_DISPLAY_FONT_SCALE * H;
  const SIGN = 'år 2026 nr. 7 løbenr. å-14';

  it('engraves the sign text inside the width it is shown with, not 1.6 times wider', () => {
    const xs = inkX(SIGN);
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...xs)).toBeLessThanOrEqual(SHOWN + 1e-6);
    expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(0.9 * SHOWN);
  });

  it('keeps the shown box for centred and right-aligned text and for a width factor', () => {
    const centre = inkX(SIGN, { align: 'center' });
    expect(Math.min(...centre)).toBeGreaterThanOrEqual(-SHOWN / 2);
    expect(Math.max(...centre)).toBeLessThanOrEqual(SHOWN / 2 + 1e-6);
    const right = inkX(SIGN, { align: 'right' });
    expect(Math.min(...right)).toBeGreaterThanOrEqual(-SHOWN - 1e-6);
    expect(Math.max(...right)).toBeLessThanOrEqual(0);
    for (const widthFactor of [0.7, 1.5]) {
      const xs = inkX(SIGN, { widthFactor });
      expect(Math.max(...xs), String(widthFactor)).toBeLessThanOrEqual(SHOWN * widthFactor + 1e-6);
      expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(0.9 * SHOWN * widthFactor);
    }
  });

  it('narrows no letter below 45 % of its width, so it stays readable', () => {
    const every = Object.values(FACIT).map((f) => f.upper + f.lower).join('') + '0123456789+-*/.=,:;()[]<>°±%_!?&#\'"@×²³µ·•';
    const fits = [...every].map((ch) => [ch, engravingLetterFit(ch)!] as const);
    for (const [ch, fit] of fits) expect(fit, ch).toBeGreaterThanOrEqual(0.45);
  });

  it('draws the middle dot', () => {
    expect(missingStrokeGlyphs('A·B')).toEqual([]);
    expect(key('A·B')).not.toBe(key('A.B'));
  });
});

describe('TXTEXP on MTEXT with several lines and heights', () => {
  const mtext = (value: string): MTextEntity => ({
    ...makeBaseProps(doc0()), id: 'm', type: 'mtext', text: value, position: pt(0, 0), height: H, width: 200, rotation: 0, lineSpacing: 1.35,
  });
  const yRange = (pts: { y: number }[]) => [Math.min(...pts.map((p) => p.y)), Math.max(...pts.map((p) => p.y))];

  it('engraves each line in its own height and keeps the shown line pitch', () => {
    const out = explodeTextToPolylines(mtext('{\\H2x;BIG}\\PSMALL')).map((s) => s.vertices);
    const big = out.filter((s) => s.every((p) => p.y > -1.33 * H));
    const small = out.filter((s) => s.every((p) => p.y <= -1.33 * H));
    const [bigLow, bigHigh] = yRange(big.flat());
    const [smallLow, smallHigh] = yRange(small.flat());
    expect(bigHigh - bigLow).toBeCloseTo(2 * H, 6);
    expect(smallHigh - smallLow).toBeCloseTo(H, 6);
    // Runs of another height stand on the line's baseline (one text height under the top), as on the screen.
    expect(smallLow).toBeCloseTo(-H - (H * 5) / 3, 6);
    expect(bigLow).toBeCloseTo(-H, 6);
  });

  it('engraves the bullet the list shows', () => {
    const shown = explodeTextToPolylines(mtext('- Hul'));
    expect(shown.length).toBeGreaterThan(0);
    expect(JSON.stringify(shown.map((s) => s.vertices))).not.toBe(JSON.stringify(explodeTextToPolylines(mtext('-Hul')).map((s) => s.vertices)));
  });

  it('refuses a stacked fraction clearly and leaves the drawing unchanged', () => {
    const doc = doc0();
    doc.entities.push({ ...mtext('M8 \\S1/2;'), id: 'frac' } as CadEntity);
    const before = JSON.stringify(doc);
    const res = startCommand('TXTEXP', doc, new Set(['frac']));
    expect(res.docPatch).toBeUndefined();
    expect(res.logs?.join(' ')).toMatch(/stacked fraction/);
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('engraves the value a field shows', () => {
    const doc = doc0();
    doc.entities.push({ ...text('old'), id: 'f', fieldExpr: '%<\\AcVar Filename>%' } as CadEntity);
    doc.entities.push({ ...text(doc.name), id: 'plain' } as CadEntity);
    const engraved = (id: string) => startCommand('TXTEXP', doc, new Set([id])).docPatch!(doc).entities
      .filter((e) => e.type === 'polyline').map((e) => (e as { vertices: unknown }).vertices);
    expect(engraved('f')).toEqual(engraved('plain'));
  });
});

describe('TXTEXP strokes reach the laser files unchanged', () => {
  it('writes the same strokes to DXF and SVG', () => {
    const doc = doc0();
    doc.entities.push({ ...text('Tél. Ærø·Øst ąę ÇĞİŞ', { position: pt(10, 20), rotation: 0.4, widthFactor: 0.8 }), id: 'a' } as CadEntity);
    doc.entities.push({
      ...makeBaseProps(doc), id: 'b', type: 'mtext', text: '{\\H2x;SKILT}\\Pnr. 7 · ß', position: pt(0, -40), height: 5, width: 80, rotation: 0, lineSpacing: 1.35,
    } as CadEntity);
    const after = startCommand('TXTEXP', doc, new Set(['a', 'b'])).docPatch!(doc);
    const engraved = after.entities.filter((e) => e.type === 'polyline').map((e) => (e as { vertices: { x: number; y: number }[] }).vertices);
    expect(after.entities.some((e) => e.type === 'text' || e.type === 'mtext')).toBe(false);

    const back = parseDxf(writeDxf(after), 'laser.dxf');
    const fromDxf = back.entities.filter((e) => e.type === 'polyline').map((e) => (e as { vertices: { x: number; y: number }[] }).vertices);
    expect(fromDxf.length).toBe(engraved.length);
    // Same order, same vertices (the DXF keeps 1e-4 drawing units or better).
    engraved.forEach((s, i) => {
      expect(fromDxf[i].length).toBe(s.length);
      s.forEach((p, j) => expect(Math.hypot(p.x - fromDxf[i][j].x, p.y - fromDxf[i][j].y)).toBeLessThan(1e-4));
    });

    const svg = exportDocumentToSvg(after);
    const paths = [...svg.matchAll(/<path d="(M [^"]+)"/g)].map((m) =>
      m[1].replace(/[ML]/g, ' ').trim().split(/\s+/).map(Number).reduce<{ x: number; y: number }[]>((pts, v, i, all) => (i % 2 ? pts : [...pts, { x: v, y: -all[i + 1] }]), []));
    expect(paths.length).toBe(engraved.length);
    engraved.forEach((s, i) => {
      expect(paths[i].length).toBe(s.length);
      s.forEach((p, j) => expect(Math.hypot(p.x - paths[i][j].x, p.y - paths[i][j].y)).toBeLessThan(0.01));
    });
  });
});
