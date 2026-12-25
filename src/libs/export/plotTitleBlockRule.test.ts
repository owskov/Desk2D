import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { titleBlockIsDefault } from '@core/titleBlockDetect';
import { buildBatchPdfExport, type BatchPdfConfig } from './index';

// pdf-dialog-skriftfelt-02 (K2), requirement 4: the PDF routes that offer "Include Title Block" follow the PDF
// dialog's rule. A page whose title block is only Desk2D's default (no sheets, an untouched auto sheet) gets no
// Desk2D title block next to the drawing's own; a sheet set up by the user keeps its choice.

const pdfText = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes);
const line = (doc: CadDocument, x1: number, y1: number, x2: number, y2: number): CadEntity =>
  ({ ...makeBaseProps(doc), type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;

/** The K2 plate: a part and the customer's CARTOUCHE block with attributes beside it. */
function customerPlate(sheets: boolean): CadDocument {
  const doc = createBlankDocument('platine-PL-2207-indA', 'mm');
  if (!sheets) doc.layouts = [];
  doc.blocks.CARTOUCHE = {
    name: 'CARTOUCHE', basePoint: { x: 0, y: 0 },
    entities: [line(doc, 0, 0, 160, 0), line(doc, 160, 0, 160, 40), line(doc, 160, 40, 0, 40), line(doc, 0, 40, 0, 0)],
    attDefs: [['TITRE', 'Titre'], ['NUMERO', 'Numero de plan'], ['DATE', 'Date']].map(([tag, prompt], i) => ({ tag, prompt, defaultValue: '', position: { x: 10, y: 10 + 8 * i }, height: 3 })),
  };
  doc.entities = [line(doc, 0, 0, 200, 0), line(doc, 200, 0, 200, 120),
    { ...makeBaseProps(doc), type: 'insert', blockName: 'CARTOUCHE', position: { x: 260, y: -60 }, scaleX: 1, scaleY: 1, rotation: 0,
      attributes: { TITRE: 'PLATINE DE FIXATION', NUMERO: 'PL-2207', DATE: '2026-11-03' } } as CadEntity];
  return doc;
}

const cfg: BatchPdfConfig = {
  paperSize: 'A3', orientation: 'landscape', monochrome: false, includeTitleBlock: true,
  includeLayers: false, pdfA: false, useDocLayoutSettings: false, includeAllLayouts: false,
};
const batch = (doc: CadDocument, c: BatchPdfConfig = cfg) => pdfText(buildBatchPdfExport([{ doc }], 'merged', c).bytes);

describe('Batch PDF follows the PDF dialog\'s title-block rule', () => {
  it('a drawing without sheets or with untouched auto sheets prints only its own title block', () => {
    for (const sheets of [false, true]) {
      const doc = customerPlate(sheets);
      expect(titleBlockIsDefault(doc, sheets ? doc.layouts[0] : createBlankDocument('x', 'mm').layouts[0])).toBe(true);
      for (const c of [cfg, { ...cfg, useDocLayoutSettings: true }]) {
        const pdf = batch(doc, c);
        expect(pdf).toContain('(PL-2207)');
        expect(pdf, `sheets ${sheets}, own settings ${c.useDocLayoutSettings}`).not.toContain('(DRAWING TITLE)');
      }
    }
  });

  it('a plain drawing keeps Desk2D\'s title block; a sheet the user set up keeps its own choice', () => {
    const plain = createBlankDocument('Washer', 'mm');
    plain.entities = [line(plain, 0, 0, 40, 0)];
    expect(batch(plain)).toContain('(DRAWING TITLE)');
    const setUp = customerPlate(true);
    setUp.layouts[0] = { ...setUp.layouts[0], drawingNumber: 'K-7', scale: 2 };
    expect(titleBlockIsDefault(setUp, setUp.layouts[0])).toBe(false);
    expect(batch(setUp)).toContain('(DRAWING TITLE)');
  });
});
