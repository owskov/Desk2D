import { describe, expect, it } from 'vitest';
import {
  createBlankDocument, createDefaultLayouts, entityMatchesBox, makeBaseProps, pickBestEntity,
  type CadDocument, type PlotAreaChoice,
} from '@core/index';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, trUi } from '@core/i18n';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { exportDocumentToPdf } from '@export/pdfExporter';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { checkSheetFit } from '@export/sheetFit';
import { pt } from '@geom/index';
import { nestParts2D } from './nestingEngine';
import { nestSheetsOnlyDoc } from './nestExport';
import { printedNestPartName } from './nestSheetTitle';

function packed(customName?: string) {
  const d = createBlankDocument('Bracket', 'mm');
  d.entities.push({
    ...makeBaseProps(d), type: 'polyline', closed: true,
    vertices: [pt(0, 0), pt(100, 0), pt(100, 50), pt(0, 50)],
  });
  const input = parseDxf(writeDxf(d), 'Bracket.dxf');
  const id = input.entities[0].id;
  return nestParts2D(input, [id], {
    sheetWidth: 250, sheetHeight: 200, spacing: 5, sheetMargin: 5, quantities: { [id]: 10 },
    origin: pt(150, 0), drawSheetLabels: true, quality: 'fast',
    partNameOverrides: customName ? { [id]: customName } : undefined,
  }).doc;
}

const sheet = {
  ...createDefaultLayouts('mm')[0], paperSize: 'A3' as const, orientation: 'landscape' as const,
  scale: 1, title: 'Bracket', autoTitle: 'Bracket', showTitleBlock: true, viewports: undefined,
};
const box = { minX: 143, minY: -10, maxX: 408, maxY: 203 };
function print(d: CadDocument, plotArea: PlotAreaChoice, layout = sheet) {
  return new TextDecoder('latin1').decode(exportDocumentToPdf(d, layout, { plotArea, lang: 'da' }));
}

describe('Plot packed sheets after reopening the entire drawing', () => {
  it.each(['f2d', 'dxf', 'dwg'])('isolates picks and counts printed placements in %s', async (format) => {
    await loadAppLanguage('da');
    const source = packed();
    const d = format === 'f2d' ? deserializeProject(serializeProject(source))
      : format === 'dxf' ? parseDxf(writeDxf(source), 'Bracket.dxf')
      : (await parseDwg(writeDwgR2000(source), 'Bracket.dwg')).doc;
    expect(d.entities).toHaveLength(15);
    const picked = d.entities.filter(e => entityMatchesBox(e, box, false, d));
    expect(picked.filter(e => e.nestCopy?.role === 'part')).toHaveLength(6);
    expect(picked.every(e => e.nestCopy?.sheet === 0 && !e.groupId)).toBe(true);
    const edge = pickBestEntity(d, pt(200, 55), 2);
    expect(edge?.nestCopy?.sheet).toBe(0);
    expect(pickBestEntity(d, pt(200, 30), 0, undefined, true)?.id).toBe(edge?.id);
    expect(pickBestEntity(d, pt(200, 30), 0)).toBeNull();
    const plot = nestSheetsOnlyDoc(d, '', { forPlot: true });
    const selection = { kind: 'selection' as const, ids: picked.map(e => e.id) };
    for (const area of [selection, { kind: 'window' as const, box }]) {
      expect(checkSheetFit(plot, sheet, undefined, area)).toBeNull();
      const a4 = checkSheetFit(plot, { ...sheet, paperSize: 'A4' }, undefined, area);
      if (area.kind === 'window') expect(a4?.larger?.paperSize).toBe('A3');
      else expect(a4).toBeNull();
      const pdf = print(plot, area);
      expect(pdf).toContain('(Bracket)');
      expect(pdf).toContain('Plade 1: Emne #1');
      expect(pdf).toContain('\\3276');
      expect(pdf).not.toContain('Plade 2:');
    }
    const second = plot.entities.filter(e => e.nestCopy?.sheet === 1);
    const partial = print(plot, { kind: 'selection', ids: [second[0].id] }, { ...sheet, title: 'Custom' });
    expect(partial).toContain('(Custom)');
    expect(partial).toMatch(/Plade 2: Emne #1.*\\3271/);
    expect(partial).not.toContain('Plade 1:');
  });

  it.each(SUPPORTED_APP_LANGUAGES)('uses the active %s catalogue for default names only', async lang => {
    await loadAppLanguage(lang);
    const tag = { run: 'r', role: 'part' as const, partName: 'Part #17' };
    const prefix = trUi('Part', lang, 'nestPart') + ' #17';
    expect(printedNestPartName(tag, lang)).toBe(prefix);
    expect(printedNestPartName({ ...tag, partName: 'Part #17 (100.0×50.0, 2H)' }, lang)).toMatch(prefix);
    expect(printedNestPartName({ ...tag, customPartName: true }, lang)).toBe('Part #17');
  });

  it('keeps an explicit name matching the default through both exchange formats', async () => {
    await loadAppLanguage('da');
    const source = packed('Part #1');
    for (const doc of [parseDxf(writeDxf(source)), (await parseDwg(writeDwgR2000(source))).doc]) {
      expect(print(doc, { kind: 'window', box })).toContain('Plade 1: Part #1');
    }
  });

  it('keeps numbering, hidden entities and named parts separate from automatic labels', async () => {
    await loadAppLanguage('da');
    const plot = nestSheetsOnlyDoc(packed(), '', { forPlot: true });
    const [first, other] = plot.entities;
    first.nestCopy = { ...first.nestCopy!, partName: 'Part #1 special' };
    other.visible = false;
    const pdf = print(plot, { kind: 'window', box });
    expect(pdf).toContain('Part #1 special');
    expect(pdf).toMatch(/Emne #1.*\\3274/);
    expect(pdf).not.toContain('Plade 2:');
    const both = print(plot, { kind: 'extents' });
    expect(both).toMatch(/Plade 1:.*Plade 2:/);
  });
});
