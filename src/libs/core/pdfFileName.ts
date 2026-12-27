/**
 * One rule for the name a PDF is saved under, used by PLOT and PUBLISH in the browser and in the
 * desktop app's save dialog alike (pdf-ark-filnavn-01).
 *
 * `Drawing_Sheet_A4.pdf` from a sheet, `Drawing_area_1-2_A4.pdf` for a part of Model at 1:2 and
 * `Drawing_A4.pdf` for the whole drawing fitted to the page. Black and white adds `_mono`.
 *
 * Pure functions only (no DOM, no React).
 */
import type { AppLanguage } from './i18n';
import { plotRatio } from './plotScale';
import { drawingBaseName } from './paperSheet';
import type { LayoutConfig, PlotAreaChoice } from './types';

/** »udsnit« in each UI language: a Window or Selection of Model, not the whole drawing. */
const AREA_WORD: Record<AppLanguage, string> = {
  da: 'udsnit',
  en: 'area',
  de: 'Ausschnitt',
  es: 'área',
  fr: 'zone',
  it: 'area',
  nl: 'uitsnede',
  no: 'utsnitt',
  pl: 'fragment',
  pt: 'área',
  sv: 'utsnitt',
  tr: 'alan',
  zh: '局部',
};

/** The desktop host keeps at most this many characters of a suggested name (`sanitize_export_filename`). */
const NATIVE_NAME_LIMIT = 180;
const RESERVED_WINDOWS = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/**
 * One part of a file name that Windows, macOS and Linux all accept and that the desktop app's save
 * dialog keeps unchanged. Colons and slashes become `-` (`1:2` → `1-2`, `A/B` → `A-B`); other characters
 * no system allows are removed. Letters of every script (`图纸`, `Çizim`, `Tegning æøå`) stay.
 */
export function safeFileNamePart(text: string): string {
  return text
    .replace(/[:/\\]/g, '-')
    // eslint-disable-next-line no-control-regex
    .replace(/[<>"|?*\x00-\x1f\x7f-\x9f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
}

/** A whole name without extension: also never hidden (leading dot), reserved on Windows or longer than the desktop keeps. */
export function safeFileBase(text: string, ext = '.pdf', fallback = 'Drawing'): string {
  let base = safeFileNamePart(text).replace(/^[. ]+/, '');
  const room = NATIVE_NAME_LIMIT - Array.from(ext).length;
  const chars = Array.from(base);
  if (chars.length > room) base = chars.slice(0, room).join('').replace(/[. ]+$/, '');
  if (!base) base = fallback;
  return RESERVED_WINDOWS.test(base) ? `${base}_` : base;
}

/** `1-2` for a fixed scale; nothing for Fit to paper or a sheet whose viewports carry the scale. */
export function pdfScalePart(layout: Pick<LayoutConfig, 'scale' | 'viewports' | 'tiledPrint' | 'tileScale'>): string {
  if (layout.tiledPrint) {
    const s = layout.tileScale && layout.tileScale > 0 ? layout.tileScale : layout.scale > 0 ? layout.scale : 1;
    return plotRatio(s).replace(':', '-');
  }
  if ((layout.viewports?.length ?? 0) > 0 || !(layout.scale > 0)) return '';
  return plotRatio(layout.scale).replace(':', '-');
}

export interface PdfFileNameInput {
  /** The drawing's name; a CAD extension is dropped. */
  drawing: string;
  /** The one sheet printed. Leave out for Model and for several sheets. */
  sheet?: string;
  /** PLOT only: paper, scale and black and white of the page. */
  layout?: Pick<LayoutConfig, 'paperSize' | 'scale' | 'monochrome' | 'viewports' | 'tiledPrint' | 'tileScale'>;
  /** PLOT from Model: a Window or Selection is an area (»udsnit«); the whole drawing is not. */
  area?: PlotAreaChoice['kind'];
  /** PUBLISH: every page is black and white. */
  monochrome?: boolean;
  lang?: AppLanguage;
}

/** The name without `.pdf`, as PUBLISH shows it in its name field. */
export function pdfFileBase({ drawing, sheet, layout, area, monochrome, lang = 'en' }: PdfFileNameInput): string {
  const parts = [safeFileNamePart(drawingBaseName(drawing))];
  const sheetPart = sheet ? safeFileNamePart(sheet) : '';
  if (sheetPart) parts.push(sheetPart);
  else if (layout) {
    if (area === 'window' || area === 'selection') parts.push(AREA_WORD[lang] ?? AREA_WORD.en);
    const scale = pdfScalePart(layout);
    if (scale) parts.push(scale);
  }
  if (layout) parts.push(layout.paperSize);
  if (layout ? layout.monochrome : monochrome) parts.push('mono');
  return safeFileBase(parts.filter(Boolean).join('_'));
}

/** The full name a PDF is downloaded or suggested under. */
export function pdfFileName(input: PdfFileNameInput): string {
  return `${pdfFileBase(input)}.pdf`;
}
