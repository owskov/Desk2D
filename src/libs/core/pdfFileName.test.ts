import { describe, expect, it } from 'vitest';
import { formatPlotScaleText, normalizePlotScaleText, parsePlotScaleText } from './dimLegibility';
import { pdfFileBase, pdfFileName, safeFileBase, safeFileNamePart } from './pdfFileName';
import type { LayoutConfig } from './types';
import { PLOT_SCALE_PRESETS } from './viewportSheetCheck';

const page = (over: Partial<LayoutConfig> = {}) => ({ paperSize: 'A4' as const, scale: 0, monochrome: false, ...over });

/** Mirror of the desktop host's `sanitize_export_filename` (src-tauri/src/lib.rs): a name it changes would differ from the browser. */
function nativeSuggestion(raw: string): string {
  const base = (raw.split(/[/\\]/).pop() ?? '').trim();
  const cleaned = Array.from(base).map((c) => (/[\u0000-\u001f\u007f-\u009f<>:"/\\|?*]/.test(c) ? '_' : c)).join('');
  const trimmed = cleaned.trim().replace(/^\.+/, '').trim();
  return Array.from(trimmed).slice(0, 180).join('') || 'drawing.f2d';
}

describe('pdf-ark-filnavn-01: one rule for PDF file names', () => {
  it('two named A4 sheets of one drawing get two names, as PUBLISH names them', () => {
    const flange = pdfFileName({ drawing: 'Beslag.dwg', sheet: 'Flange', layout: page() });
    const frame = pdfFileName({ drawing: 'Beslag.dwg', sheet: 'Ramme', layout: page() });
    expect([flange, frame]).toEqual(['Beslag_Flange_A4.pdf', 'Beslag_Ramme_A4.pdf']);
    expect(pdfFileBase({ drawing: 'Beslag.dwg', sheet: 'Flange' })).toBe('Beslag_Flange');
    expect(pdfFileBase({ drawing: 'Beslag.dwg' })).toBe('Beslag');
  });

  it('a sheet keeps its name whatever scale its page has; the viewports carry the scale', () => {
    expect(pdfFileName({ drawing: 'Beslag', sheet: 'Ramme', layout: page({ scale: 2 }) })).toBe('Beslag_Ramme_A4.pdf');
    expect(pdfFileName({ drawing: 'Beslag', sheet: 'Ramme', layout: page({ viewports: [] }), area: 'window' })).toBe('Beslag_Ramme_A4.pdf');
  });

  it('from Model: whole drawing fitted keeps its name, a fixed scale and an area are named', () => {
    expect(pdfFileName({ drawing: 'Beslag', layout: page() })).toBe('Beslag_A4.pdf');
    expect(pdfFileName({ drawing: 'Beslag', layout: page(), area: 'extents' })).toBe('Beslag_A4.pdf');
    expect(pdfFileName({ drawing: 'Beslag', layout: page({ scale: 2 }) })).toBe('Beslag_1-2_A4.pdf');
    expect(pdfFileName({ drawing: 'Beslag', layout: page({ scale: 2 }), area: 'window' })).toBe('Beslag_area_1-2_A4.pdf');
    expect(pdfFileName({ drawing: 'Beslag', layout: page({ scale: 2 }), area: 'window', lang: 'da' })).toBe('Beslag_udsnit_1-2_A4.pdf');
    expect(pdfFileName({ drawing: 'Beslag', layout: page(), area: 'selection', lang: 'de' })).toBe('Beslag_Ausschnitt_A4.pdf');
    expect(pdfFileName({ drawing: 'Plan', layout: page({ paperSize: 'A3', scale: 12.5 }) })).toBe('Plan_1-12.5_A3.pdf');
    expect(pdfFileName({ drawing: 'Plan', layout: page({ tiledPrint: true, tileScale: 1 }) })).toBe('Plan_1-1_A4.pdf');
  });

  it('the area word is there in every UI language', () => {
    const langs = ['da', 'en', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'] as const;
    const words = langs.map((lang) => pdfFileBase({ drawing: 'D', layout: page(), area: 'window', lang }).split('_')[1]);
    expect(words).toEqual(['udsnit', 'area', 'Ausschnitt', 'área', 'zone', 'area', 'uitsnede', 'utsnitt', 'fragment', 'área', 'utsnitt', 'alan', '局部']);
  });

  it('black and white adds _mono, for PLOT and for PUBLISH', () => {
    expect(pdfFileName({ drawing: 'Desenho1', layout: page({ monochrome: true }) })).toBe('Desenho1_A4_mono.pdf');
    expect(pdfFileName({ drawing: 'Beslag', sheet: 'Ramme', layout: page({ monochrome: true }) })).toBe('Beslag_Ramme_A4_mono.pdf');
    expect(pdfFileBase({ drawing: 'Beslag', monochrome: true })).toBe('Beslag_mono');
  });

  it('removes what Windows, macOS or Linux do not allow and keeps letters of every script', () => {
    expect(safeFileNamePart('Snit A/B: 1:2')).toBe('Snit A-B- 1-2');
    expect(safeFileNamePart('a<b>c"d|e?f*g\u0007h')).toBe('abcdefgh');
    expect(safeFileNamePart('  end dots...  ')).toBe('end dots');
    expect(pdfFileName({ drawing: '图纸1', sheet: '法兰', layout: page({ paperSize: 'A3' }) })).toBe('图纸1_法兰_A3.pdf');
    expect(pdfFileName({ drawing: 'Çizim ğüşİı', sheet: 'Öğe', layout: page() })).toBe('Çizim ğüşİı_Öğe_A4.pdf');
    expect(pdfFileName({ drawing: 'Tegning æøå', sheet: 'Ærø', layout: page() })).toBe('Tegning æøå_Ærø_A4.pdf');
    expect(safeFileBase('.hidden')).toBe('hidden');
    expect(safeFileBase('CON')).toBe('CON_');
    expect(safeFileBase('***')).toBe('Drawing');
  });

  it('the desktop save dialog suggests exactly the browser name, also for long and several-sheet names', () => {
    const names = [
      pdfFileName({ drawing: 'Beslag', sheet: 'Flange', layout: page() }),
      pdfFileName({ drawing: 'Desenho1', layout: page({ monochrome: true }) }),
      pdfFileName({ drawing: '图纸1', layout: page({ scale: 5 }), area: 'window', lang: 'zh' }),
      pdfFileName({ drawing: 'Snit: A/B', sheet: 'x?y', layout: page({ scale: 2 }) }),
      `${pdfFileBase({ drawing: 'Beslag' })}.pdf`,
      `${safeFileBase(`${pdfFileBase({ drawing: 'Beslag', monochrome: true })}_sheets`)}.pdf`,
      pdfFileName({ drawing: '长'.repeat(300), sheet: 'Ark', layout: page() }),
      pdfFileName({ drawing: 'x'.repeat(175) + '.   ', layout: page() }),
    ];
    for (const name of names) expect(nativeSuggestion(name)).toBe(name);
    expect(Array.from(names[6]).length).toBe(180);
    expect(names[6].endsWith('.pdf')).toBe(true);
  });
});

describe('pdf-ark-filnavn-01: quick scales 1:2 and 1:5 read like the field', () => {
  it('has 1:2 and 1:5 among the quick scales', () => {
    expect(PLOT_SCALE_PRESETS).toEqual([0, 1, 2, 5, 10, 20, 50, 100]);
  });

  it('shows a typed scale as the ratio the buttons show', () => {
    expect(formatPlotScaleText(2)).toBe('1:2');
    expect(formatPlotScaleText(0)).toBe('0');
    expect(normalizePlotScaleText('2')).toBe('1:2');
    expect(normalizePlotScaleText(' 1 / 5 ')).toBe('1:5');
    expect(normalizePlotScaleText('12,5')).toBe('1:12.5');
    expect(normalizePlotScaleText('5:1')).toBe('5:1');
    expect(normalizePlotScaleText('0,2')).toBe('5:1');
    expect(normalizePlotScaleText('abc')).toBe('abc');
    for (const p of PLOT_SCALE_PRESETS) expect(parsePlotScaleText(formatPlotScaleText(p))).toBe(p);
  });

  it('inch and feet-inch scales keep their own ratio (1/4" = 1\'-0" is 1:48)', () => {
    expect(formatPlotScaleText(48)).toBe('1:48');
    expect(formatPlotScaleText(96)).toBe('1:96');
    expect(normalizePlotScaleText('48')).toBe('1:48');
  });
});
