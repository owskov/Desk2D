import { matBlockTransform, pointInPolygon, type Point2D } from '@geom/index';
import { arctextGlyphs, createId, explodeEntity, transformEntityByMatrix } from './entityOps';
import { stripFilletMemory } from './filletMemory';
import { auditAndRecoverDocument } from './analysisOps';
import { hasRichMTextCodes, parseRichMText } from './richMtext';
import type { ArcTextEntity, CadDocument, CadEntity, InsertEntity, MTextEntity, PolylineEntity, TextEntity, XrefEntity } from './types';
import { TEXT_DISPLAY_FONT_SCALE, mtextLinePitch } from './textMetrics';

// TXTEXP single-line engraving font (Desk2D's own design, GPL-3.0-or-later).
// Grid: x 0..6 is 0.6 x text height wide, y 0 is the capital height, 6 the baseline, 2 the x-height of small
// letters and 7.6 the descender. A point is two digits "xy" or "x,y" with decimals; slash separates strokes.
// Each letter is centred in the cell the shown letter takes, see `explodeTextToPolylines`.
const font: Record<string,string> = {
 A:'06 30 66/15 55',B:'06 00 40 51 52 43 03/43 54 55 46 06',C:'60 10 01 05 16 66',D:'06 00 40 61 65 46 06',E:'60 00 06 66/03 43',F:'06 00 60/03 43',G:'60 10 01 05 16 66 63 43',H:'00 06/60 66/03 63',I:'10 30/20 26/16 36',J:'60 66 16 05',K:'00 06/60 03 66',L:'00 06 66',M:'06 00 33 60 66',N:'06 00 66 60',O:'10 50 61 65 56 16 05 01 10',P:'06 00 50 61 62 53 03',Q:'10 50 61 65 56 16 05 01 10/44 66',R:'06 00 50 61 62 53 03/33 66',S:'60 10 01 02 13 53 64 65 56 06',T:'00 60/30 36',U:'00 05 16 56 65 60',V:'00 36 60',W:'00 16 33 56 60',X:'00 66/60 06',Y:'00 33 60/33 36',Z:'00 60 06 66',
 '0':'10 50 61 65 56 16 05 01 10/05 61','1':'20 30 36/16 56','2':'00 50 61 62 06 66','3':'00 50 61 52 33/52 63 65 56 06','4':'50 03 63/50 56','5':'60 00 03 53 64 65 56 06','6':'60 10 01 05 16 56 65 64 53 03','7':'00 60 26','8':'10 50 61 52 13 01 10/13 04 05 16 56 65 64 53 13','9':'63 13 02 01 10 50 61 65 56 06',
 '+':'13 53/30 36','-':'13 53','*':'00 66/60 06/03 63','/':'06 60','.':'35 36','=':'12 52/14 54',',':'35 26',':':'31 32/35 36',';':'31 32/35 26','(':'40 21 25 46',')':'20 41 45 26','[':'40 20 26 46',']':'20 40 46 26','<':'50 13 56','>':'10 53 16','Ø':'10 50 61 65 56 16 05 01 10/06 60','°':'20 40 41 21 20','±':'12 52/30 34/06 66','%':'00 66/10 20 21 11 10/45 55 56 46 45','_':'06 66','!':'30 34/36 36','?':'00 50 61 62 33 34/36 36','&':'66 11 10 20 31 35 26 16 05 04 60','#':'20 16/50 46/02 62/04 64',
 "'":'30 32','"':'20 22/40 42','@':'53 33 34 54 51 10 01 05 16 56','×':'12 54/52 14','²':'10 40 51 13 53','³':'10 50 31 52 43 13','µ':'03 06/04 15 35 44 43/44 45 55','·':'3,3.7 3,4.3','•':'3,3.4 3.5,3.6 3.6,4 3.5,4.4 3,4.6 2.5,4.4 2.4,4 2.5,3.6 3,3.4',
 // Capitals without a decomposition: Danish/Norwegian, French, German, Polish.
 'Æ':'06 30 60/30 36 66/33 53/14 34','Œ':'9,0 1,0 0,1 0,5 1,6 9,6/5,0 5,6/5,3 8,3','ẞ':'0,6 0,1 1,0 5.5,0 2.5,2.8 4.5,2.8 6,4 6,5 5,6 3,6','Ł':'1,0 1,6 6,6/0,3.8 2.6,2.2',
};
// Small letters: x-height at y 2, ascenders at 0, descenders to 7.6.
const lower: Record<string,string> = {
 a:'52 56/53 42 12 03 05 16 46 55',b:'00 06/03 12 42 53 55 46 16 05',c:'53 42 12 03 05 16 46 55',d:'50 56/53 42 12 03 05 16 46 55',e:'04 54 53 42 12 03 05 16 46 55',f:'4,0.2 3,0 2,0.8 2,6/0,2 4,2',g:'5,2 5,7 4,7.6 1,7.6 0,7/53 42 12 03 05 16 46 55',h:'00 06/03 12 42 53 56',i:'1,2 1,6/1,0.5 1,1.1',j:'3,2 3,7 2,7.6 0.5,7.6/3,0.5 3,1.1',k:'00 06/42 0,4.4/1.5,3.5 46',l:'1,0 1,5.2 1.8,6',m:'02 06/03 12 22 33 36/33 42 52 63 66',n:'02 06/03 12 42 53 56',o:'12 42 53 55 46 16 05 03 12',p:'0,2 0,7.6/03 12 42 53 55 46 16 05',q:'5,2 5,7.6/53 42 12 03 05 16 46 55',r:'02 06/0,3.4 1.4,2 3,2 4,2.6',s:'52 12 03 14 44 55 46 06',t:'2,0.8 2,5 3,6 4,6/0,2 4,2',u:'02 05 16 46 55/52 56',v:'02 2.5,6 52',w:'02 1.5,6 3,3 4.5,6 62',x:'02 56/52 06',y:'02 2.5,6/52 1.5,7.6 0.5,7.6',z:'02 52 06 56',
 'ı':'1,2 1,6','ß':'0,6 0,1.2 1,0 3.5,0 4.5,0.9 4.5,1.8 2.8,3 4.6,3.8 5,4.8 4.4,5.7 3.4,6 2.4,6','ø':'12 42 53 55 46 16 05 03 12/0,6.4 5,1.6','ł':'1.4,0 1.4,5.2 2.2,6/0,3.8 2.8,2.2',
 'æ':'0.3,2.4 1,2 2.4,2 3.2,2.8 3.2,6/3.2,3.8 1,3.8 0,4.6 0,5.3 0.8,6 2.4,6 3.2,5.2/3.2,4 7,4 7,3 6.2,2 4,2 3.2,2.8/3.2,5.2 4,6 6.2,6 7,5.4',
 'œ':'3.5,3 2.5,2 1,2 0,3 0,5 1,6 2.5,6 3.5,5 3.5,3/3.5,4 7,4 7,3 6,2 4.5,2 3.5,3/3.5,5 4.5,6 6,6 7,5.3',
};
const aliases: Record<string,string> = { 'μ':'µ', '⌀':'Ø' };

type GridPoint = [number, number];
/** Strokes in grid units (the letter body first, then `marks` accents), and the left and right edge of the body. */
interface StrokeGlyph { strokes: GridPoint[][]; left: number; right: number; body: number }
type Box = { left: number; right: number; top: number };
// Accents drawn above the letter (from 0.08 to 0.27 text heights over its top) or hung below the baseline.
const marks: Record<string, (cx: number, box: Box) => GridPoint[][]> = {
  '\u0301': (cx, { top }) => [[[cx - 0.8, top - 0.5], [cx + 1, top - 1.6]]], // acute: rises to the right
  '\u0300': (cx, { top }) => [[[cx - 1, top - 1.6], [cx + 0.8, top - 0.5]]], // grave: falls to the right
  '\u0302': (cx, { top }) => [[[cx - 1.3, top - 0.5], [cx, top - 1.6], [cx + 1.3, top - 0.5]]],
  '\u0308': (cx, { left, right, top }) => {
    const d = Math.min(1.2, Math.max(0.8, (right - left) / 2));
    return [[[cx - d, top - 0.5], [cx - d, top - 1.1]], [[cx + d, top - 0.5], [cx + d, top - 1.1]]];
  },
  '\u030a': (cx, { top }) => [Array.from({ length: 9 }, (_, i): GridPoint => [cx + 0.9 * Math.sin(i * Math.PI / 4), top - 1.05 + 0.55 * Math.cos(i * Math.PI / 4)])],
  '\u0303': (cx, { top }) => [Array.from({ length: 9 }, (_, i): GridPoint => [cx - 1.4 + i * 0.35, top - 1.05 + 0.4 * Math.sin((i / 8) * 2 * Math.PI - Math.PI)])],
  '\u0306': (cx, { top }) => [[[cx - 1.2, top - 1.6], [cx - 0.8, top - 0.6], [cx + 0.8, top - 0.6], [cx + 1.2, top - 1.6]]],
  '\u0307': (cx, { top }) => [[[cx, top - 0.5], [cx, top - 1.1]]],
  '\u0327': (cx) => [[[cx, 6], [cx, 6.5], [cx + 0.8, 6.8], [cx + 0.8, 7.3], [cx - 0.4, 7.6]]],
  '\u0328': (_cx, { right }) => [[[right - 0.5, 6], [right - 1.4, 6.7], [right - 1.1, 7.5], [right - 0.1, 7.6]]],
};

function decode(spec: string): GridPoint[][] {
  return spec.split('/').map((stroke) => stroke.split(' ').map((p): GridPoint => {
    const xy = p.includes(',') ? p.split(',') : [p[0], p[1]];
    return [Number(xy[0]), Number(xy[1])];
  }));
}
const glyphCache = new Map<string, StrokeGlyph | null>();
function directGlyph(ch: string): StrokeGlyph | undefined {
  const key = aliases[ch] ?? ch;
  const capital = font[key];
  const small = capital === undefined ? lower[key] : undefined;
  if (capital === undefined && small === undefined) return undefined;
  const strokes = decode(capital ?? small!);
  const xs = strokes.flat().map((p) => p[0]);
  return { strokes, left: Math.min(...xs), right: Math.max(...xs), body: strokes.length };
}
/** A letter as typed (one base plus any accents): its own glyph, or the base letter with drawn accents. */
function strokeGlyph(cluster: string): StrokeGlyph | undefined {
  const cached = glyphCache.get(cluster);
  if (cached !== undefined) return cached ?? undefined;
  let glyph = directGlyph(cluster.normalize('NFC'));
  if (!glyph) {
    const [base, ...accents] = [...cluster.normalize('NFD')];
    const body = accents.length > 0 && accents.every((m) => marks[m]) ? directGlyph(base === 'i' ? 'ı' : base) : undefined;
    if (body) {
      const box = { left: body.left, right: body.right, top: Math.min(...body.strokes.flat().map((p) => p[1])) };
      const strokes = [...body.strokes];
      let above = box;
      for (const m of accents) {
        const drawn = marks[m]((box.left + box.right) / 2, above);
        strokes.push(...drawn);
        if (m !== '\u0327' && m !== '\u0328') above = { ...box, top: Math.min(...drawn.flat().map((p) => p[1])) - 0.2 };
      }
      glyph = { strokes, left: body.left, right: body.right, body: body.strokes.length };
    }
  }
  glyphCache.set(cluster, glyph ?? null);
  return glyph;
}
/** Splits text into letters as typed: a character with the combining accents that follow it. */
function letters(line: string): string[] {
  const out: string[] = [];
  for (const ch of line.normalize('NFC')) {
    if (out.length > 0 && /\p{M}/u.test(ch)) out[out.length - 1] += ch;
    else out.push(ch);
  }
  return out;
}

/** Characters for which the engraving font has no single-stroke glyph, as the user typed them. */
export function missingStrokeGlyphs(text: string): string[] {
  return [...new Set(letters(text).filter((ch) => !/^\s+$/u.test(ch) && !strokeGlyph(ch)))];
}

// Advance widths in em of the sans-serif font TEXT is shown in on Windows, rounded to 0.01 em. Accented letters
// take the width of their base letter. TXTEXP puts each engraved letter in the cell the shown letter takes.
const SHOWN_EM_GROUPS: Record<string, string> = {
  '0.22': '.,:;·', '0.23': "'", '0.24': 'ijlı', '0.27': 'Ił \t', '0.28': '!', '0.3': '()[]', '0.31': 'f', '0.34': 't',
  '0.35': 'r', '0.36': 'J', '0.37': '²³', '0.38': '°', '0.39': '/"', '0.4': '-', '0.41': '_•', '0.42': 's*', '0.45': 'z?',
  '0.46': 'cx', '0.47': 'LŁ', '0.48': 'vy', '0.49': 'F', '0.5': 'k', '0.51': 'Ea', '0.52': 'Te', '0.53': 'S',
  '0.54': '0123456789ß', '0.55': 'Y', '0.56': 'P', '0.57': 'BZhnu', '0.58': 'Kµ', '0.59': 'Xbdgopq#ø', '0.6': 'R',
  '0.62': 'CVẞ', '0.65': 'A', '0.68': '+=<>±×', '0.69': 'GU', '0.7': 'D', '0.71': 'H', '0.72': 'w', '0.75': 'NOQØ',
  '0.8': '&', '0.82': '%', '0.83': 'æ', '0.86': 'mÆ', '0.9': 'M', '0.93': 'WŒœ', '0.95': '@',
};
const SHOWN_EM = new Map(Object.entries(SHOWN_EM_GROUPS).flatMap(([em, chars]) => [...chars].map((ch) => [ch, Number(em)] as const)));
function shownEm(letter: string): number {
  const nfc = letter.normalize('NFC');
  return SHOWN_EM.get(aliases[nfc] ?? nfc) ?? SHOWN_EM.get([...letter.normalize('NFD')][0]) ?? 0.55;
}
/** Smallest space kept between engraved letters, in text heights. */
const MIN_GAP = 0.12;

/**
 * How much TXTEXP narrows a letter so it fits the cell of the shown letter (1 = not narrowed). Every letter of the
 * font stays at 45 % of its width or more, so the engraving always keeps the width of the shown text.
 */
export function engravingLetterFit(letter: string): number | undefined {
  const glyph = strokeGlyph(letter);
  if (!glyph) return undefined;
  const ink = (glyph.right - glyph.left) / 10;
  const room = Math.max(0, shownEm(letter) * TEXT_DISPLAY_FONT_SCALE - MIN_GAP);
  return ink > room ? room / ink : 1;
}

interface ShownSpan { text: string; scale: number; color?: string; underline: boolean; overline: boolean }
interface ShownLine { indentEm: number; spans: ShownSpan[] }

/** The text as the canvas shows it: lines of runs with their relative height (MTEXT formatting resolved). */
export function shownEngravingLines(entity: TextEntity | MTextEntity): { lines: ShownLine[]; stackedFractions: boolean } {
  const text = entity.text.normalize('NFC');
  if (entity.type === 'mtext' && hasRichMTextCodes(text)) {
    const rich = parseRichMText(text, { height: entity.height });
    return {
      stackedFractions: rich.some((l) => l.spans.some((s) => s.stack)),
      lines: rich.map((l) => ({
        indentEm: (l.indentEm ?? 0) + (l.isBullet ? 0.25 : 0),
        // A `\C256;` / `\C0;` run becomes ByLayer / ByBlock strokes (mtext-lagfarve-01).
        spans: l.spans.map((s) => ({ text: s.text, scale: s.heightScale, color: s.colorBy === 'layer' ? 'BYLAYER' : s.colorBy === 'block' ? 'BYBLOCK' : s.color, underline: s.underline, overline: s.overline })),
      })),
    };
  }
  return {
    stackedFractions: false,
    lines: text.split(/\r?\n/).map((line) => ({ indentEm: 0, spans: [{ text: line, scale: 1, underline: false, overline: false }] })),
  };
}

/**
 * Engraving strokes for TEXT or MTEXT in the place and width the text is shown: every letter is centred in the cell
 * of the shown letter and narrowed only if it does not fit, on the shown baseline. TEXT keeps its alignment, width
 * factor and oblique angle (also from its text style); MTEXT keeps its shown line pitch and inline heights. Returns no strokes when a character or a stacked fraction cannot be drawn.
 */
export function explodeTextToPolylines(entity: TextEntity | MTextEntity, doc?: Pick<CadDocument, 'textStyles'>): PolylineEntity[] {
  const { lines, stackedFractions } = shownEngravingLines(entity);
  if (stackedFractions || lines.some((l) => l.spans.some((s) => missingStrokeGlyphs(s.text).length > 0))) return [];
  const out: PolylineEntity[] = [];
  const { height, position, rotation } = entity;
  const style = entity.styleName ? doc?.textStyles?.find((s) => s.name.toLowerCase() === entity.styleName!.toLowerCase()) : undefined;
  const isText = entity.type === 'text';
  const rawWf = isText ? entity.widthFactor ?? style?.widthFactor ?? 1 : 1;
  const wf = Number.isFinite(rawWf) && rawWf > 0 ? rawWf : 1;
  const oblique = isText ? Math.max(-85, Math.min(85, entity.obliqueDeg ?? style?.obliqueDeg ?? 0)) : 0;
  const shear = Math.tan((oblique * Math.PI) / 180);
  const em = TEXT_DISPLAY_FONT_SCALE * height;
  const pitch = isText ? 1.2 * height : mtextLinePitch(height, entity.lineSpacing);
  const align = isText ? entity.align : undefined;
  const cs = Math.cos(rotation);
  const sn = Math.sin(rotation);
  const place = (x: number, y: number) => ({ x: position.x + (x + shear * y) * cs - y * sn, y: position.y + (x + shear * y) * sn + y * cs });
  const stroke = (vertices: { x: number; y: number }[], color = entity.color) => out.push({
    id: createId(), type: 'polyline', layer: entity.layer, color, linetype: entity.linetype,
    lineweight: entity.lineweight, ltscale: entity.ltscale, vertices, closed: false,
  });
  lines.forEach((line, row) => {
    const runs = line.spans.map((span) => {
      const chars = letters(span.text);
      return { span, chars, cells: chars.map((ch) => shownEm(ch) * em * span.scale * wf) };
    });
    const width = line.indentEm * em * wf + runs.reduce((sum, r) => sum + r.cells.reduce((a, b) => a + b, 0), 0);
    let cursor = (align === 'center' ? -width / 2 : align === 'right' ? -width : 0) + line.indentEm * em * wf;
    const lineTop = -row * pitch;
    for (const { span, chars, cells } of runs) {
      const h = height * span.scale;
      // On the shown baseline. MTEXT lines hang from the insertion corner by their capital height; runs of another height share the line's baseline.
      const baseline = isText ? lineTop : lineTop - height;
      const start = cursor;
      chars.forEach((ch, i) => {
        const glyph = /^\s+$/u.test(ch) ? undefined : strokeGlyph(ch);
        if (glyph) {
          const unit = (h * wf) / 10;
          const ink = (glyph.right - glyph.left) * unit;
          const room = Math.max(0, cells[i] - MIN_GAP * h * wf);
          const k = ink > room ? room / ink : 1;
          // A narrowed letter keeps its accents at full width, so acute and grave keep their slant.
          const middle = cursor + cells[i] / 2;
          const centre = ((glyph.left + glyph.right) / 2) * unit;
          glyph.strokes.forEach((s, n) => {
            const sx = n < glyph.body ? k : 1;
            stroke(s.map(([gx, gy]) => place(middle + (gx * unit - centre) * sx, baseline + ((6 - gy) * h) / 6)), span.color ?? entity.color);
          });
        }
        cursor += cells[i];
      });
      if (span.underline && cursor > start) stroke([place(start, baseline - 0.2 * h), place(cursor, baseline - 0.2 * h)], span.color ?? entity.color);
      if (span.overline && cursor > start) stroke([place(start, baseline + 1.15 * h), place(cursor, baseline + 1.15 * h)], span.color ?? entity.color);
    }
  });
  return out;
}

/** Text objects that Text to Lines (TXTEXP) and the SVG file for a cutter turn into engraving strokes. */
export type EngravableText = TextEntity | MTextEntity | ArcTextEntity;

export function isEngravableText(e: CadEntity): e is EngravableText {
  return e.type === 'text' || e.type === 'mtext' || e.type === 'arctext';
}

/**
 * Engraving strokes for one text object as shown, `shownText` being its shown text (fields resolved by the caller).
 * Arc text gets one centred letter per place on the arc, turned like the letter, the way the DXF file writes it.
 * No strokes, and the reason, when a character has no stroke letter, MTEXT holds a stacked fraction or it is blank.
 */
export function textToEngravingStrokes(
  entity: EngravableText,
  shownText: string,
  doc?: Pick<CadDocument, 'textStyles'>,
): { strokes: PolylineEntity[]; missing: string[]; stacked: boolean } {
  if (entity.type === 'arctext') {
    const missing = missingStrokeGlyphs(shownText);
    if (missing.length > 0) return { strokes: [], missing, stacked: false };
    const strokes = arctextGlyphs(entity, shownText).flatMap((g) => explodeTextToPolylines({
      id: entity.id, type: 'text', layer: entity.layer, color: entity.color, linetype: entity.linetype,
      lineweight: entity.lineweight, ltscale: entity.ltscale, text: g.char, position: g.pos, height: entity.height,
      rotation: g.rotation, align: 'center',
    }, doc));
    return { strokes, missing: [], stacked: false };
  }
  const shown = { ...entity, text: shownText };
  const { lines, stackedFractions } = shownEngravingLines(shown);
  if (stackedFractions) return { strokes: [], missing: [], stacked: true };
  const missing = missingStrokeGlyphs(lines.map((l) => l.spans.map((s) => s.text).join('')).join('\n'));
  if (missing.length > 0) return { strokes: [], missing, stacked: false };
  return { strokes: explodeTextToPolylines(shown, doc), missing: [], stacked: false };
}

export function burstBlockInsert(insert: InsertEntity, doc: CadDocument): CadEntity[] { const block=doc.blocks[insert.blockName]; if(!block) return []; return explodeEntity(insert,doc) ?? []; }
export type TextCase = 'upper' | 'lower' | 'sentence' | 'title' | 'toggle';
export function changeTextCase(entities: readonly CadEntity[], mode: TextCase): CadEntity[] { const convert=(s:string)=>{ switch(mode) {case 'upper':return s.toUpperCase();case 'lower':return s.toLowerCase();case 'toggle':return [...s].map(c=>c===c.toUpperCase()?c.toLowerCase():c.toUpperCase()).join('');case 'title':return s.toLowerCase().replace(/(^|\s)(\p{L})/gu,(_,a:string,b:string)=>a+b.toUpperCase());case 'sentence':return s.toLowerCase().replace(/(^|[.!?]\s+)(\p{L})/gu,(_,a:string,b:string)=>a+b.toUpperCase());} }; return entities.map(e=>{ if(e.type==='text'||e.type==='mtext'||e.type==='leader'||e.type==='arctext') return {...e,text:convert(e.text)}; if(e.type==='table') return {...e,cells:e.cells.map(row=>row.map(convert))}; return e; }); }
export function createArcTextEntity(arc: Omit<ArcTextEntity,'type'|'id'>): ArcTextEntity { return {...arc,id:createId(),type:'arctext'}; }
export interface ArcTextGlyphPlacement { char:string; position:Point2D; rotation:number }
export function computeArcTextGlyphPlacements(e: ArcTextEntity): ArcTextGlyphPlacement[] { const chars=[...e.text]; if(chars.length===0) return []; const concave=e.side==='concave', sweep=((e.endAngle-e.startAngle)%(2*Math.PI)+2*Math.PI)%(2*Math.PI), offset=e.offsetFromArc ?? 0, r=concave?e.radius-offset:e.radius+offset; return chars.map((char,i)=>{const along=sweep*(i+0.5)/chars.length, a=concave?e.startAngle+along:e.endAngle-along; return {char,position:{x:e.center.x+r*Math.cos(a),y:e.center.y+r*Math.sin(a)},rotation:concave?a+Math.PI/2:a-Math.PI/2};}); }
export function createSuperHatchPattern(doc: CadDocument, boundary: readonly Point2D[], blockName: string, spacingX: number, spacingY = spacingX): InsertEntity[] { if(boundary.length<3||!(spacingX>0)||!(spacingY>0)||!doc.blocks[blockName]) return []; const xs=boundary.map(p=>p.x), ys=boundary.map(p=>p.y), out:InsertEntity[]=[]; const minX=Math.min(...xs), maxX=Math.max(...xs), minY=Math.min(...ys), maxY=Math.max(...ys); for(let y=minY+spacingY/2;y<maxY;y+=spacingY) for(let x=minX+spacingX/2;x<maxX;x+=spacingX) if(pointInPolygon({x,y},boundary)) out.push({id:createId(),type:'insert',layer:doc.currentLayer,color:'BYLAYER',linetype:'BYLAYER',lineweight:-1,ltscale:1,blockName,position:{x,y},scaleX:1,scaleY:1,rotation:0}); return out; }
export function flattenDocument2DWithStats(doc: CadDocument): {
  doc: CadDocument;
  changedIds: string[];
  changedBlockDefs: number;
} {
  const clone = structuredClone(doc);
  const sanitize = (obj: unknown): boolean => {
    if (!obj || typeof obj !== 'object') return false;
    let mutated = false;
    if (Array.isArray(obj)) {
      for (const item of obj) {
        if (sanitize(item)) mutated = true;
      }
      return mutated;
    }
    const rec = obj as Record<string, unknown>;
    if ('z' in rec) {
      const zv = rec.z;
      delete rec.z;
      if (typeof zv === 'number' && Math.abs(zv) > 1e-9) mutated = true;
      else if (zv !== undefined && zv !== 0) mutated = true;
    }
    if ('importedZ' in rec) {
      const izv = rec.importedZ;
      delete rec.importedZ;
      if (typeof izv === 'number' && Math.abs(izv) > 1e-9) mutated = true;
      else if (izv !== undefined && izv !== 0) mutated = true;
    }
    for (const [k, v] of Object.entries(rec)) {
      if (typeof v === 'number' && !Number.isFinite(v)) {
        rec[k] = 0;
        mutated = true;
      } else if (v && typeof v === 'object') {
        if (sanitize(v)) mutated = true;
      }
    }
    return mutated;
  };
  const changedIds: string[] = [];
  for (const e of clone.entities) {
    if (sanitize(e)) changedIds.push(e.id);
  }
  let changedBlockDefs = 0;
  for (const b of Object.values(clone.blocks ?? {})) {
    if (sanitize(b.entities)) changedBlockDefs++;
  }
  return {
    doc: changedIds.length > 0 || changedBlockDefs > 0 ? clone : doc,
    changedIds,
    changedBlockDefs,
  };
}

export function flattenDocument2D(doc: CadDocument): CadDocument {
  return flattenDocument2DWithStats(doc).doc;
}
export function copyNestedBlockEntity(parent: InsertEntity | XrefEntity, childId: string, doc: CadDocument): CadEntity | null { const block=parent.type==='insert'?doc.blocks[parent.blockName]:undefined, children=parent.type==='insert'?block?.entities:parent.entities, child=children?.find(e=>e.id===childId); if(!child) return null; const m=matBlockTransform(parent.position,parent.rotation,parent.scaleX,parent.scaleY,block?.basePoint ?? {x:0,y:0}); return stripFilletMemory({...transformEntityByMatrix(child,m),id:createId()}); }
