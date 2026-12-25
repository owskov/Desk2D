import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES } from '@core/i18n';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { browserDownloadNote, copyWarning, dwgLossQuestion, hasLoweredObjects, loweredNote, paletteNote, saveDetail } from './saveNotice';
import { editableCopyFormats, serializeDrawingDwg } from './drawingDwg';

/**
 * A DWG save that turns objects into loose lines says so on screen and offers a way on. Linear, aligned, angular,
 * radius, diameter and ordinate dimensions are native DWG dimensions; an arc-length dimension still becomes lines.
 */

function drawing(extra: (base: ReturnType<typeof makeBaseProps>) => CadEntity[] = () => []): CadDocument {
  const doc = createBlankDocument();
  const base = makeBaseProps(doc);
  doc.entities = [
    { ...base, id: 'edge', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
    { ...base, id: 'dim', layer: 'DIMENSIONS', type: 'dimension', dimType: 'arcLength',
      p1: { x: 0, y: 0 }, p2: { x: 25, y: 0 }, p3: { x: 0, y: 25 }, textPos: { x: 30, y: 30 } },
    ...extra(base),
  ] as CadEntity[];
  return doc;
}

const copy = (doc: CadDocument, fileName = 'Drawing1.dwg') => ({ fileName, notices: serializeDrawingDwg(doc).notices, pendingBlock: false });

describe('DWG save of dimensions', () => {
  beforeAll(async () => { await Promise.all(SUPPORTED_APP_LANGUAGES.map(loadAppLanguage)); });

  it('counts only the dimensions written as loose geometry; the others stay dimensions', async () => {
    const doc = drawing(base => [
      { ...base, id: 'lin', type: 'dimension', dimType: 'linear', linearDir: 'horizontal',
        p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: -15 } },
    ] as CadEntity[]);
    const { bytes, notices } = serializeDrawingDwg(doc);
    expect(notices).toContain('Converted to plain geometry (arcLengthDimension × 1)');
    const back = (await parseDwg(bytes, 'Drawing1.dwg')).doc.entities;
    expect(back.filter(e => e.type === 'dimension')).toMatchObject([{ dimType: 'linear', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } }]);
    // The arc-length dimension: its arc, extension lines, arrows and text, as before.
    expect(back.find(e => e.type === 'text')).toMatchObject({ text: '⌒39.27' });
  });

  it('says on screen, in English and Danish, that the dimension can no longer be edited, and how to keep it', () => {
    const en = copyWarning([copy(drawing())], 'en');
    expect(en).toContain('Drawing1.dwg: 1 arc length dimension was saved as loose lines and can no longer be edited in the DWG file.');
    expect(en).toContain('Save as .f2d to keep it editable.');
    expect(en).not.toContain('Content was changed or omitted');
    expect(en).not.toContain('Also save as .f2d to retain Desk2D data.');
    // The DIMENSIONS layer color is kept exactly for Desk2D: no palette sentence.
    expect(en).not.toContain('palette');
    const da = copyWarning([copy(drawing())], 'da');
    expect(da).toContain('Drawing1.dwg: 1 buelængdemål er gemt som løse streger og kan ikke længere redigeres i DWG-filen.');
    expect(da).toContain('Gem som .f2d, så det stadig kan redigeres.');
    expect(da).not.toContain('Indhold er ændret');
  });

  it('counts several dimensions and other objects per kind', () => {
    const doc = drawing(base => [
      { ...base, id: 'd2', type: 'dimension', dimType: 'arcLength', p1: { x: 0, y: 0 }, p2: { x: 30, y: 0 }, p3: { x: 0, y: 30 }, textPos: { x: 35, y: 35 } },
      { ...base, id: 'd3', type: 'dimension', dimType: 'arcLength', p1: { x: 0, y: 0 }, p2: { x: 40, y: 0 }, p3: { x: 0, y: 40 }, textPos: { x: 45, y: 45 } },
      { ...base, id: 'h', type: 'hatch', pattern: 'ANSI31', angle: 0, scale: 1,
        loops: [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]] },
    ] as CadEntity[]);
    const en = copyWarning([copy(doc)], 'en');
    expect(en).toContain('Drawing1.dwg: 3 arc length dimensions and 1 hatch were saved as loose lines');
    expect(en).toContain('Save as .f2d to keep them editable.');
    expect(copyWarning([copy(doc)], 'da')).toContain('3 buelængdemål og 1 skravering er gemt som løse streger');
  });

  it('names a type it has no word for as objects, and as other objects next to a named one', () => {
    const only = { fileName: 'A.dwg', notices: [loweredNote({ wipeout: 2 })], pendingBlock: false };
    expect(copyWarning([only], 'en')).toContain('A.dwg: 2 objects were saved as loose lines');
    const mixed = { fileName: 'A.dwg', notices: [loweredNote({ dimension: 1, wipeout: 2, mline: 1 })], pendingBlock: false };
    expect(copyWarning([mixed], 'en')).toContain('A.dwg: 1 dimension and 3 other objects were saved as loose lines');
  });

  it('names each file when several drawings are saved at once', () => {
    const a = { fileName: 'Plate.dwg', notices: [loweredNote({ dimension: 3 })], pendingBlock: false };
    const b = { fileName: 'Frame.dwg', notices: [loweredNote({ table: 1 })], pendingBlock: false };
    const c = { fileName: 'Notes.dwg', notices: [], pendingBlock: false };
    const en = copyWarning([a, b, c], 'en');
    expect(en).toContain('Saved as loose lines that can no longer be edited in the DWG files: Plate.dwg (3 dimensions) and Frame.dwg (1 table).');
    expect(en).not.toContain('Notes.dwg');
  });

  it('keeps the generic line only for other losses, and leaves the command history copy without the sentence', () => {
    const doc = drawing();
    doc.customProperties = { material: 'steel' };
    const both = copyWarning([copy(doc)], 'en');
    expect(both).toContain('1 arc length dimension was saved as loose lines');
    expect(both).toContain('Content was changed or omitted. See the command history.');
    const log = copyWarning([copy(drawing())], 'en', { log: true });
    expect(log).not.toContain('1 arc length dimension');
    expect(saveDetail('Converted to plain geometry (dimension × 1)', 'en')).toBe('DWG · saved as loose lines, no longer editable: 1 dimension');
    expect(saveDetail('Converted to plain geometry (dimension × 1)', 'da')).toBe('DWG · gemt som løse streger, kan ikke længere redigeres: 1 mål');
  });

  it.each([...SUPPORTED_APP_LANGUAGES])('writes the whole notice in the UI language (%s)', lang => {
    const text = copyWarning([copy(drawing())], lang);
    expect(text).not.toMatch(/dwgLowered\.|dwgPalette\./);
    expect(text).toContain('Drawing1.dwg');
    expect(text).toContain('.f2d');
    if (lang !== 'en') {
      expect(text).not.toContain('was saved as loose lines');
      expect(text).not.toContain('Save as .f2d to keep it editable.');
      expect(text).not.toContain('Content was changed');
    }
  });
});

describe('the way on after a lowered DWG save', () => {
  it('offers .f2d and DXF when DXF keeps every object, and DXF really keeps the hatch editable', () => {
    const doc = createBlankDocument();
    doc.entities = [{ ...makeBaseProps(doc), id: 'h', type: 'hatch', pattern: 'ANSI31', angle: 0, scale: 1,
      loops: [[{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]] } as CadEntity];
    const { notices } = serializeDrawingDwg(doc);
    expect(hasLoweredObjects(notices)).toBe(true);
    expect(editableCopyFormats(doc, notices)).toEqual(['f2d', 'dxf']);
    const back = parseDxf(writeDxf(doc), 'Drawing1.dxf').entities;
    expect(back.filter(e => e.type === 'hatch')).toHaveLength(1);
  });

  it('offers only .f2d for an arc-length dimension, which DXF also writes as lines', () => {
    const { notices } = serializeDrawingDwg(drawing());
    expect(editableCopyFormats(drawing(), notices)).toEqual(['f2d']);
  });

  it('offers nothing for ordinary dimensions: DWG keeps them editable', () => {
    const doc = createBlankDocument();
    const base = makeBaseProps(doc);
    doc.entities = [
      { ...base, id: 'd1', type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: -15 } },
      { ...base, id: 'd2', type: 'dimension', dimType: 'aligned', p1: { x: 0, y: 0 }, p2: { x: 30, y: 40 }, textPos: { x: 10, y: 30 } },
      { ...base, id: 'd3', type: 'dimension', dimType: 'radius', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 }, textPos: { x: 30, y: 10 } },
      { ...base, id: 'd4', type: 'dimension', dimType: 'diameter', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 }, textPos: { x: 30, y: 10 } },
      { ...base, id: 'd5', type: 'dimension', dimType: 'angular', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 }, p3: { x: 0, y: 20 }, textPos: { x: 15, y: 15 } },
      { ...base, id: 'd6', type: 'dimension', dimType: 'ordinate', ordinateAxis: 'x', p1: { x: 20, y: 0 }, p2: { x: 20, y: -20 }, textPos: { x: 20, y: -20 } },
    ] as CadEntity[];
    const { notices } = serializeDrawingDwg(doc);
    expect(hasLoweredObjects(notices)).toBe(false);
    expect(editableCopyFormats(doc, notices)).toEqual([]);
  });

  it('offers only .f2d when DXF would also simplify something', () => {
    const doc = drawing(base => [
      { ...base, id: 'lead', type: 'leader', points: [{ x: 0, y: 0 }, { x: 10, y: 10 }], text: 'A', textHeight: 2.5 },
    ] as CadEntity[]);
    const { notices } = serializeDrawingDwg(doc);
    expect(editableCopyFormats(doc, notices)).toEqual(['f2d']);
  });

  it('offers nothing when the DWG save lowered nothing', () => {
    const doc = createBlankDocument();
    doc.entities = [{ ...makeBaseProps(doc), type: 'line', id: 'one', p1: { x: 0, y: 0 }, p2: { x: 25, y: 15 } }];
    const { notices } = serializeDrawingDwg(doc);
    expect(editableCopyFormats(doc, notices)).toEqual([]);
  });

  it('asks before a DWG save that loses editable content, naming what is lost, in every language', () => {
    const doc = drawing(base => [
      { ...base, id: 'brk', type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 },
        textPos: { x: 25, y: -10 }, breaks: [{ x: 10, y: -10 }] },
    ] as CadEntity[]);
    const { notices } = serializeDrawingDwg(doc);
    const en = dwgLossQuestion(notices, 'en')!;
    expect(en.title).toBe('Save as DWG?');
    expect(en.message).toBe('1 arc length dimension and 1 dimension with breaks become loose lines in the DWG file and can no longer be edited there.');
    expect([en.saveDwg, en.alsoF2d, en.cancel]).toEqual(['Save as DWG', 'Also save a .f2d (recommended)', 'Cancel']);
    const da = dwgLossQuestion(notices, 'da')!;
    expect([da.saveDwg, da.alsoF2d]).toEqual(['Gem som DWG', 'Gem også en .f2d (anbefalet)']);
    expect(da.message).toContain('1 buelængdemål og 1 mål med brud bliver til løse streger');
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const q = dwgLossQuestion(notices, lang)!;
      for (const text of Object.values(q)) expect(text, lang).not.toMatch(/dwgAsk\.|dwgLowered\.|\{/);
      if (lang !== 'en') expect(q.alsoF2d, lang).not.toBe(en.alsoF2d);
    }
  });

  it('asks about other Desk2D data too, and never when only colors change or nothing is lost', () => {
    const doc = createBlankDocument();
    doc.entities = [{ ...makeBaseProps(doc), type: 'line', id: 'one', p1: { x: 0, y: 0 }, p2: { x: 25, y: 15 } }];
    expect(dwgLossQuestion(serializeDrawingDwg(doc).notices, 'en')).toBeNull();
    expect(dwgLossQuestion([paletteNote([{ name: 'A', from: '#123457', to: 160 }], [])], 'en')).toBeNull();
    expect(dwgLossQuestion(['Parametric data omitted'], 'en')?.message).toBe('Some Desk2D data, such as parameters, is not kept in the DWG file.');
    // Ordinary dimensions stay dimensions: nothing to ask.
    const dims = createBlankDocument();
    dims.entities = [{ ...makeBaseProps(dims), type: 'dimension', id: 'lin', dimType: 'linear', linearDir: 'horizontal',
      p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 }, textPos: { x: 50, y: -15 } }] as CadEntity[];
    expect(dwgLossQuestion(serializeDrawingDwg(dims).notices, 'en')).toBeNull();
  });

  it('names viewports on the sheets that other programs will not show, in every language', () => {
    const kept = '2 layout viewport(s) are kept for reopening in Desk2D but are not native DWG viewports yet — other CAD programs show those layouts without them.';
    const q = dwgLossQuestion([kept], 'en')!;
    expect(q.message).toBe('2 viewports on the sheets are kept only for Desk2D. Other CAD programs show those sheets without them.');
    expect(dwgLossQuestion([kept.replace('2 layout', '1 layout') + '; 3 layout viewport(s) were too large to store and are not in the file.'], 'en')!.message)
      .toBe('1 viewport on the sheets is kept only for Desk2D. Other CAD programs show the sheet without it. 3 viewports on the sheets are too large for the DWG file and are left out.');
    expect(dwgLossQuestion([kept], 'da')!.message).toContain('2 visningsvinduer på arkene gemmes kun til Desk2D.');
    for (const lang of ['de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'] as const) {
      expect(dwgLossQuestion([kept], lang)!.message).toContain('2');
      expect(dwgLossQuestion([kept], lang)!.message).not.toMatch(/dwgAsk|viewport\(s\)/);
    }
  });

  it('says where a browser download went, and why', () => {
    expect(browserDownloadNote('Plate.dwg', 'en')).toBe('“Plate.dwg” is in your browser’s downloads folder. This browser cannot choose where to save a file.');
    expect(browserDownloadNote('Plate.dwg', 'da')).toContain('“Plate.dwg” ligger i browserens mappe til overførsler.');
    // A browser that has a file picker only says where the download went.
    expect(browserDownloadNote('Plate.dwg', 'en', true)).toBe('“Plate.dwg” is in your browser’s downloads folder.');
    expect(browserDownloadNote('Plate.dwg', 'zh', true)).toBe('“Plate.dwg”位于浏览器的下载文件夹中。');
  });
});
