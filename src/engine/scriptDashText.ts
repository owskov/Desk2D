/**
 * script-svar-01 point 2: -MTEXT and -STYLE in a script. -MTEXT places the MTEXT the dialog places (style, layer,
 * UCS); each script line after the box is one line of the text, an empty line ends it. -STYLE makes or changes a text
 * style with Desk2D's nearest font and makes it current.
 */
import type { Point2D } from '@geom/index';
import { findTableName, makeBaseProps, tableNameKey, ucsRotation, type CadDocument, type CadEntity, type TextStyle } from '@core/index';
import { adjustMTextAnchorToTopLeft } from '@dxf/parser';
import type { ActiveCommandState } from './commandRunner';
import { askRes, fmt, invalidAnswer, isEnter, keyword, notInDrawing, numberOf, pointOf, unavailable, validName, word, yesNo, type Data, type Res, type ScriptDashHandler, type ScriptDashPayload } from './scriptDashPrompts';

function textHeightOf(doc: CadDocument): number {
  const style = doc.currentTextStyle ? doc.textStyles?.find((s) => s.name === doc.currentTextStyle) : undefined;
  return style && style.height > 0 ? style.height : doc.settings.textHeight ?? 2.5;
}

const MTEXT_CORNER = 'Specify opposite corner or [Height/Justify/Line spacing/Rotation/Style/Width]';
const JUSTIFY = ['TL', 'TC', 'TR', 'ML', 'MC', 'MR', 'BL', 'BC', 'BR'];

function mtextInput(state: ActiveCommandState, sd: ScriptDashPayload, raw: string, doc: CadDocument): Res {
  const name = state.name;
  const d = sd.data;
  switch (sd.key) {
    case 'corner1': {
      const p = pointOf(raw, doc);
      if (!p) return invalidAnswer(state, raw);
      return askRes(name, 'corner2', MTEXT_CORNER, { ...d, c1: p });
    }
    case 'corner2': {
      const opt = keyword(raw, ['Height', 'Justify', 'Line spacing', 'Rotation', 'Style', 'Width']);
      if (opt === 'Height') return askRes(name, 'height', 'Specify height', d, fmt(d.height as number));
      if (opt === 'Justify') return askRes(name, 'just', 'Enter justification [TL/TC/TR/ML/MC/MR/BL/BC/BR]', d, d.just as string);
      if (opt === 'Line spacing') return askRes(name, 'spacingType', 'Enter line spacing type [At least/Exactly]', d, 'At least');
      if (opt === 'Rotation') return askRes(name, 'rotation', 'Specify rotation angle', d, fmt(d.rotation as number));
      if (opt === 'Style') return askRes(name, 'style', 'Enter style name or [?]', d, (d.style as string) ?? doc.currentTextStyle ?? 'Standard');
      if (opt === 'Width') return askRes(name, 'width', 'Specify width', d);
      if (word(raw) === 'C' || word(raw) === 'COLUMNS') return unavailable(state, raw.trim());
      const p = pointOf(raw, doc, d.c1 as Point2D);
      if (!p) return invalidAnswer(state, raw);
      return askRes(name, 'text', 'MText (an empty line ends the text)', { ...d, c2: p, lines: [] }, '');
    }
    case 'height': {
      const v = isEnter(raw) ? (d.height as number) : numberOf(raw);
      if (v === null || v <= 0) return invalidAnswer(state, raw);
      return askRes(name, 'corner2', MTEXT_CORNER, { ...d, height: v });
    }
    case 'just': {
      const j = isEnter(raw) ? (d.just as string) : word(raw);
      if (!JUSTIFY.includes(j)) return invalidAnswer(state, raw);
      return askRes(name, 'corner2', MTEXT_CORNER, { ...d, just: j });
    }
    case 'spacingType': {
      if (!isEnter(raw) && !keyword(raw, ['At least', 'Exactly'])) return invalidAnswer(state, raw);
      return askRes(name, 'spacing', 'Enter line spacing factor or distance', d, '1x');
    }
    case 'spacing': {
      const t = raw.trim().replace(/x$/i, '');
      const v = isEnter(raw) ? 1 : numberOf(t);
      if (v === null || v <= 0) return invalidAnswer(state, raw);
      // A factor (2x) or a distance (5): Desk2D keeps a factor of the height, 1.35 for single spacing.
      const factor = /x$/i.test(raw.trim()) || isEnter(raw) ? v * 1.35 : v / (d.height as number);
      return askRes(name, 'corner2', MTEXT_CORNER, { ...d, spacing: factor });
    }
    case 'rotation': {
      const v = isEnter(raw) ? (d.rotation as number) : numberOf(raw, true);
      if (v === null) return invalidAnswer(state, raw);
      return askRes(name, 'corner2', MTEXT_CORNER, { ...d, rotation: v });
    }
    case 'style': {
      const s = isEnter(raw) ? ((d.style as string) ?? doc.currentTextStyle ?? 'Standard') : raw.trim();
      const found = findTableName((doc.textStyles ?? []).map((x) => x.name), s);
      if (!found && tableNameKey(s) !== tableNameKey('Standard')) return notInDrawing(state, 'Text style', s);
      return askRes(name, 'corner2', MTEXT_CORNER, { ...d, style: found ?? s });
    }
    case 'width': {
      const v = numberOf(raw);
      if (v === null || v < 0) return invalidAnswer(state, raw);
      const c1 = d.c1 as Point2D;
      return askRes(name, 'text', 'MText (an empty line ends the text)', { ...d, c2: { x: c1.x + v, y: c1.y }, widthOnly: true, lines: [] }, '');
    }
    case 'text': {
      const lines = d.lines as string[];
      if (!isEnter(raw)) return askRes(name, 'text', 'MText (an empty line ends the text)', { ...d, lines: [...lines, raw] }, '');
      if (lines.length === 0) return { nextState: null, logs: ['MTEXT: No text was typed, so nothing was placed.'] };
      return placeMText(d, lines.join('\n'), doc);
    }
    default:
      return invalidAnswer(state, raw);
  }
}

/** The MTEXT the dialog places, from the box the script gave: top-left by default, or at the justification point. */
function placeMText(d: Data, text: string, doc: CadDocument): Res {
  const c1 = d.c1 as Point2D;
  const c2 = d.c2 as Point2D;
  const height = d.height as number;
  const rotDeg = d.rotation as number;
  const rotation = (rotDeg * Math.PI) / 180 + ucsRotation(doc.ucs);
  const minX = Math.min(c1.x, c2.x);
  const maxX = Math.max(c1.x, c2.x);
  const widthOnly = Boolean(d.widthOnly);
  const minY = widthOnly ? c1.y : Math.min(c1.y, c2.y);
  const maxY = widthOnly ? c1.y : Math.max(c1.y, c2.y);
  const width = maxX - minX;
  const just = d.just as string;
  const col = just[1] === 'L' ? 0 : just[1] === 'C' ? 0.5 : 1;
  const row = just[0] === 'T' ? 0 : just[0] === 'M' ? 0.5 : 1;
  const anchor = { x: minX + col * width, y: maxY - row * (maxY - minY) };
  const attPt = JUSTIFY.indexOf(just) + 1;
  const spacing = d.spacing as number;
  const position = attPt === 1 ? anchor : adjustMTextAnchorToTopLeft(anchor, attPt, text, height, width, spacing, rotation);
  const styleName = (d.style as string | undefined) ?? doc.currentTextStyle;
  const activeStyle = styleName ? doc.textStyles?.find((s) => s.name === styleName) : undefined;
  const ent: CadEntity = {
    ...makeBaseProps(doc),
    layer: doc.layers.some((l) => l.name === 'TEXT') ? 'TEXT' : doc.currentLayer,
    type: 'mtext',
    position,
    text,
    height,
    width,
    rotation,
    lineSpacing: spacing,
    ...(styleName ? { styleName } : {}),
    ...(activeStyle?.fontFamily ? { fontFamily: activeStyle.fontFamily } : {}),
    ...(activeStyle?.bold ? { bold: true } : {}),
    ...(activeStyle?.italic ? { italic: true } : {}),
    ...(activeStyle?.annotative ? { annotative: true } : {}),
  } as CadEntity;
  return { nextState: null, docPatch: (doc2) => ({ ...doc2, entities: [...doc2.entities, ent] }), pushUndo: true, logs: ['MTEXT placed.'] };
}

function styleInput(state: ActiveCommandState, sd: ScriptDashPayload, raw: string, doc: CadDocument): Res {
  const name = state.name;
  const d = sd.data;
  const styles = doc.textStyles ?? [];
  switch (sd.key) {
    case 'name': {
      const t = isEnter(raw) ? (doc.currentTextStyle ?? 'Standard') : raw.trim();
      if (t === '?') return { nextState: null, logs: [`STYLE: ${styles.map((s) => s.name).join(', ') || 'Standard'}`] };
      if (!validName(t)) return invalidAnswer(state, raw);
      const existing = styles.find((s) => tableNameKey(s.name) === tableNameKey(t));
      const base: TextStyle = existing ?? { name: t, fontFamily: 'sans', height: 0, widthFactor: 1, obliqueDeg: 0, bold: false, italic: false };
      return askRes(name, 'font', 'Specify font name or font filename (for SHX)', { style: base, isNew: !existing }, existing ? fontLabel(existing) : 'txt');
    }
    case 'font': {
      const style = { ...(d.style as TextStyle) };
      if (!isEnter(raw)) Object.assign(style, fontOf(raw.trim()));
      return askRes(name, 'height', 'Specify height of text or [Annotative]', { ...d, style, shx: /\.shx$|^(txt|simplex|romans|iso|gothic\w*)$/i.test(raw.trim()) }, fmt(style.height));
    }
    case 'height': {
      const style = { ...(d.style as TextStyle) };
      if (/^A(NNOTATIVE)?$/i.test(raw.trim())) return askRes(name, 'annotative', 'Create annotative text style? [Yes/No]', d, 'Yes');
      const v = isEnter(raw) ? style.height : numberOf(raw);
      if (v === null || v < 0) return invalidAnswer(state, raw);
      return askRes(name, 'width', 'Specify width factor', { ...d, style: { ...style, height: v } }, fmt(style.widthFactor));
    }
    case 'annotative': {
      const yes = yesNo(raw, true);
      if (yes === null) return invalidAnswer(state, raw);
      return askRes(name, 'height', 'Specify height of text or [Annotative]', { ...d, style: { ...(d.style as TextStyle), annotative: yes } }, fmt((d.style as TextStyle).height));
    }
    case 'width': {
      const style = d.style as TextStyle;
      const v = isEnter(raw) ? style.widthFactor : numberOf(raw);
      if (v === null || v <= 0) return invalidAnswer(state, raw);
      return askRes(name, 'oblique', 'Specify obliquing angle', { ...d, style: { ...style, widthFactor: v } }, fmt(style.obliqueDeg));
    }
    case 'oblique': {
      const style = d.style as TextStyle;
      const v = isEnter(raw) ? style.obliqueDeg : numberOf(raw, true);
      if (v === null || Math.abs(v) > 85) return invalidAnswer(state, raw);
      return askRes(name, 'backwards', 'Display text backwards? [Yes/No]', { ...d, style: { ...style, obliqueDeg: v } }, 'No');
    }
    case 'backwards':
    case 'upsideDown':
    case 'vertical': {
      const yes = yesNo(raw, false);
      if (yes === null) return invalidAnswer(state, raw);
      if (yes) return unavailable(state, raw.trim());
      if (sd.key === 'backwards') return askRes(name, 'upsideDown', 'Display text upside-down? [Yes/No]', d, 'No');
      // AutoCAD asks Vertical? only for an SHX font.
      if (sd.key === 'upsideDown' && d.shx) return askRes(name, 'vertical', 'Vertical? [Yes/No]', d, 'No');
      return saveStyle(d.style as TextStyle, doc);
    }
    default:
      return invalidAnswer(state, raw);
  }
}

function fontLabel(s: TextStyle): string {
  return s.strokeFont && s.strokeFont !== 'none' ? s.strokeFont : s.fontFamily === 'mono' ? 'Courier New' : s.fontFamily === 'serif' ? 'Times New Roman' : 'Arial';
}

/** The nearest of Desk2D's fonts for a font name in a script. */
function fontOf(font: string): Partial<TextStyle> {
  const f = font.replace(/\.(shx|ttf|otf)$/i, '').toLowerCase();
  const stroke = (['simplex', 'romans', 'iso', 'gothic'] as const).find((s) => f === s || f.startsWith(s));
  if (stroke) return { strokeFont: stroke, fontFamily: 'sans' };
  if (f === 'txt' || f.startsWith('iso')) return { strokeFont: 'iso', fontFamily: 'sans' };
  const bold = /bold|\bbd\b/.test(f);
  const italic = /italic|\bit\b|oblique/.test(f);
  const family: TextStyle['fontFamily'] = /courier|mono|consol/.test(f) ? 'mono' : /times|serif|roman|georgia|garamond/.test(f) ? 'serif' : 'sans';
  return { fontFamily: family, strokeFont: 'none', bold, italic };
}

function saveStyle(style: TextStyle, doc: CadDocument): Res {
  const exists = (doc.textStyles ?? []).some((s) => tableNameKey(s.name) === tableNameKey(style.name));
  return {
    nextState: null,
    docPatch: (d) => ({
      ...d,
      textStyles: exists ? (d.textStyles ?? []).map((s) => (tableNameKey(s.name) === tableNameKey(style.name) ? style : s)) : [...(d.textStyles ?? []), style],
      currentTextStyle: style.name,
    }),
    pushUndo: true,
    logs: [`STYLE: "${style.name}" is now the current text style.`],
  };
}

export const SCRIPT_DASH_MTEXT: ScriptDashHandler = {
  start: (name, doc) => askRes(name, 'corner1', 'Specify first corner', { height: textHeightOf(doc), rotation: 0, just: 'TL', spacing: 1.35 }),
  input: mtextInput,
};

export const SCRIPT_DASH_STYLE: ScriptDashHandler = {
  start: (name, doc) => askRes(name, 'name', 'Enter name of text style or [?]', {}, doc.currentTextStyle ?? 'Standard'),
  input: styleInput,
};
