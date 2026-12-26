import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity, type LayoutConfig } from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg } from '@dwg/index';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { exportDocumentToPdf } from '@export/pdfExporter';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { paperBoxSelection } from '../../engine/paperCommands';
import { onDesk2dTitleBlock, sheetHasOwnTitleArea, titleBlockTexts } from './paperSheet';
import { paperPatch } from './paperSpaceView';

/**
 * papirrum-skriv-03: the sheet work (notes on the paper, box selection) and Desk2D's title block with its fields and
 * material (titelblok-oplysninger) work together. A note written in the strip keeps the title block and its material,
 * a box over the title block picks only objects of the sheet, and all of it goes through F2D, DXF, DWG and PDF.
 * Model Space is never changed.
 */
const MATERIAL = 'S235JR, 3 mm';
const NOTE_TEXT = 'REV B: HOLE MOVED';
const PT = 72 / 25.4;

function sheetWithNoteInStrip(): CadDocument {
  const doc = createBlankDocument('Bracket', 'mm');
  doc.entities.push({ ...makeBaseProps(doc), id: 'm1', type: 'circle', center: { x: 0, y: 0 }, radius: 80 } as CadEntity);
  const layout: LayoutConfig = {
    ...doc.layouts[0],
    showTitleBlock: true,
    title: 'Flange-160',
    drawingNumber: 'FL-160',
    revision: 'Rev B',
    material: MATERIAL,
    paperEntities: [],
  };
  const onSheet: CadDocument = { ...doc, layouts: [layout, ...doc.layouts.slice(1)], activeSpace: layout.id };
  const note = { ...makeBaseProps(doc), id: 'rev-note', type: 'text', position: { x: 40, y: 18 }, text: NOTE_TEXT, height: 3.5, rotation: 0 } as CadEntity;
  return paperPatch(layout.id, (v) => ({ ...v, entities: [...v.entities, note] }))(onSheet);
}

const sheetOf = (d: CadDocument, name: string) => d.layouts.find((l) => l.name === name)!;
const texts = (d: CadDocument, l: LayoutConfig) => titleBlockTexts(d, l, (l.orientation === 'portrait' ? 297 : 420) * PT, 'f').map((t) => t.text);
const textOf = (e: CadEntity) => (e.type === 'text' ? e.text : '');

describe('papirrum-skriv-03: notes on the sheet and Desk2D\'s title block work together', () => {
  it('a note in the strip keeps the title block and its material', () => {
    const doc = sheetWithNoteInStrip();
    const l = doc.layouts[0];
    expect(onDesk2dTitleBlock(l, { x: 42, y: 19 })).toBe(true);
    expect(l.keepTitleBlock).toBe(true);
    expect(sheetHasOwnTitleArea(doc, l)).toBe(false);
    expect(l.material).toBe(MATERIAL);
    expect(texts(doc, l)).toEqual(expect.arrayContaining(['Flange-160', MATERIAL]));
  });

  it('a box over the whole title block picks only the note, never the title block', () => {
    const doc = sheetWithNoteInStrip();
    const strip = { minX: 5, minY: 5, maxX: 415, maxY: 40 };
    expect([...paperBoxSelection(doc, new Set(), strip, false, false)]).toEqual(['rev-note']);
    expect([...paperBoxSelection(doc, new Set(), strip, true, false)]).toEqual(['rev-note']);
  });

  it('the PDF has the note, the material and the title', () => {
    const doc = sheetWithNoteInStrip();
    const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, doc.layouts[0]));
    expect(pdf).toContain(`(${NOTE_TEXT})`);
    expect(pdf).toContain('(MATERIAL)');
    expect(pdf).toContain(`(${MATERIAL})`);
    expect(pdf).toContain('(Flange-160)');
  });

  it('F2D, DXF and DWG keep the note on the sheet, the material and the title block; Model is unchanged', async () => {
    const doc = sheetWithNoteInStrip();
    const name = doc.layouts[0].name;
    const f2d = deserializeProject(serializeProject(doc), 'b.f2d');
    const dxf = parseDxf(writeDxf(doc), 'b.dxf');
    const dwg = (await parseDwg(serializeDrawingDwg(doc).bytes, 'b.dwg')).doc;
    for (const [label, back] of [['F2D', f2d], ['DXF', dxf], ['DWG', dwg]] as const) {
      const l = sheetOf(back, name);
      expect(l.showTitleBlock, label).toBe(true);
      expect(l.material, label).toBe(MATERIAL);
      expect(sheetHasOwnTitleArea(back, l), label).toBe(false);
      expect(l.paperEntities?.map(textOf), label).toContain(NOTE_TEXT);
      expect(back.entities.map(textOf), label).not.toContain(NOTE_TEXT);
      expect(back.entities.filter((e) => e.type === 'circle').length, label).toBe(1);
      expect(texts(back, l), label).toContain(MATERIAL);
    }
    expect(sheetOf(f2d, name).keepTitleBlock).toBe(true);
    expect(sheetOf(dxf, name).keepTitleBlock).toBe(true);
  });
});
