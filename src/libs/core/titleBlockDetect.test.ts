import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type BlockDefinition, type CadDocument, type CadEntity, type LayoutConfig } from '@core/index';
import { parseDxf } from '@dxf/index';
import { applyOwnTitleBlockDefault, findOwnTitleBlock } from './titleBlockDetect';

// pdf-dialog-skriftfelt-02 (K2): synthetic drawings with and without a title block of their own. A found title block
// turns Desk2D's off; an unsure one leaves the choice as it is (and the dialog says so); none leaves it on.

const line = (doc: CadDocument, x1: number, y1: number, x2: number, y2: number, layer = '0'): CadEntity =>
  ({ ...makeBaseProps(doc), layer, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;
const text = (doc: CadDocument, x: number, y: number, s: string, h = 2.5, layer = '0'): CadEntity =>
  ({ ...makeBaseProps(doc), layer, type: 'text', position: { x, y }, text: s, height: h, rotation: 0, align: 'left' }) as CadEntity;
const box = (doc: CadDocument, x: number, y: number, w: number, h: number, layer = '0'): CadEntity[] =>
  [line(doc, x, y, x + w, y, layer), line(doc, x + w, y, x + w, y + h, layer), line(doc, x + w, y + h, x, y + h, layer), line(doc, x, y + h, x, y, layer)];
const insert = (doc: CadDocument, blockName: string, x: number, y: number, attributes?: Record<string, string>): CadEntity =>
  ({ ...makeBaseProps(doc), type: 'insert', blockName, position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0, ...(attributes ? { attributes } : {}) }) as CadEntity;
const block = (name: string, entities: CadEntity[], tags: [string, string][] = []): BlockDefinition => ({
  name, basePoint: { x: 0, y: 0 }, entities,
  attDefs: tags.map(([tag, prompt], i) => ({ tag, prompt, defaultValue: '', position: { x: 2, y: 2 + 5 * i }, height: 2.5 })),
});

/** A plain part: outline, holes as lines, notes. */
function part(name = 'Part'): CadDocument {
  const doc = createBlankDocument(name, 'mm');
  doc.entities = [...box(doc, 0, 0, 200, 120), text(doc, 10, 130, '4x M6'), text(doc, 10, 140, 'Ø10 H7')];
  return doc;
}

describe('a title block of its own is told apart from the drawing', () => {
  it('1. block with attributes named CARTOUCHE (the K2 plate): found', () => {
    const doc = part('platine');
    doc.blocks.CARTOUCHE = block('CARTOUCHE', box(doc, 0, 0, 160, 40), [['TITRE', 'Titre'], ['NUMERO', 'Numero de plan'], ['DATE', 'Date']]);
    doc.entities.push(insert(doc, 'CARTOUCHE', 260, -60, { TITRE: 'PLATINE', NUMERO: 'PL-2207', DATE: '2026-11-03' }));
    expect(findOwnTitleBlock(doc, null)).toMatchObject({ status: 'found', kind: 'attributes', name: 'CARTOUCHE', space: 'model' });
  });

  it('2. block with attributes and a neutral name, found by its field tags in German', () => {
    const doc = part();
    doc.blocks.KOPF = block('KOPF', [], [['BENENNUNG', 'Benennung'], ['ZEICHNUNGSNR', 'Zeichnungsnummer'], ['MASSTAB', 'Maßstab'], ['GEZ', 'Gezeichnet']]);
    doc.entities.push(insert(doc, 'KOPF', 300, 0));
    expect(findOwnTitleBlock(doc, null)).toMatchObject({ status: 'found', kind: 'attributes', name: 'KOPF' });
  });

  it('3. title block drawn as lines and text (frame, grid, labels in Danish): found', () => {
    const doc = part();
    doc.entities.push(...box(doc, 220, 0, 180, 40), line(doc, 220, 20, 400, 20), line(doc, 310, 0, 310, 40),
      text(doc, 222, 32, 'Titel'), text(doc, 312, 32, 'Tegn. nr.'), text(doc, 222, 12, 'Tegnet af'), text(doc, 312, 12, 'Målestok'));
    expect(findOwnTitleBlock(doc, null)).toMatchObject({ status: 'found', kind: 'drawn' });
  });

  it('4. Desk2D\'s own title block block left in the drawing: found', () => {
    const doc = part();
    doc.blocks.DESK2D_TITLEBLOCK_1 = block('DESK2D_TITLEBLOCK_1', box(doc, 0, 0, 277, 22), [['TITLE', 'Title'], ['DRAWING_NO', 'Drawing no.']]);
    doc.entities.push(insert(doc, 'DESK2D_TITLEBLOCK_1', 0, -40, { TITLE: 'Part', DRAWING_NO: '7' }));
    expect(findOwnTitleBlock(doc, null)).toMatchObject({ status: 'found', kind: 'desk2d' });
  });

  it('5. the sheet\'s own title block in paper space: found, on a sheet that shows a plain model', () => {
    const doc = part();
    const sheet: LayoutConfig = {
      ...doc.layouts[0], id: 'S1', name: 'FOLHA 1', paperSize: 'A3', orientation: 'landscape', viewports: [], showTitleBlock: true,
      paperEntities: [...box(doc, 300, 12, 110, 28), text(doc, 305, 30, 'CARIMBO REV B', 4)],
    };
    expect(findOwnTitleBlock(doc, sheet)).toMatchObject({ status: 'found', space: 'paper' });
    expect(findOwnTitleBlock(doc, { ...sheet, paperEntities: [text(doc, 20, 250, 'NOTE')] }).status).toBe('none');
  });

  it('6. a plain part: none', () => {
    expect(findOwnTitleBlock(part(), null).status).toBe('none');
  });

  it('7. notes that mention a scale and a date are not a title block: none', () => {
    const doc = part();
    doc.entities.push(text(doc, 0, -20, 'SCALE 1:2'), text(doc, 0, -30, 'All dimensions checked against the drawing of 12 March, scale as noted'),
      text(doc, 0, -40, 'DATE 2026-12-25'));
    expect(findOwnTitleBlock(doc, null).status).toBe('none');
  });

  it('8. a tag block with attributes placed many times (door tags) is a symbol: none', () => {
    const doc = part();
    doc.blocks.DOORTAG = block('DOORTAG', box(doc, 0, 0, 10, 5), [['NUMBER', 'Door number'], ['DATE', 'Date'], ['TITLE', 'Type']]);
    for (let i = 0; i < 6; i++) doc.entities.push(insert(doc, 'DOORTAG', 20 * i, 200));
    expect(findOwnTitleBlock(doc, null).status).toBe('none');
  });

  it('9. field labels without lines, or a block with neutral attributes: unsure (the choice stays)', () => {
    const labels = part();
    labels.entities.push(text(labels, 300, 30, 'TITLE'), text(labels, 300, 20, 'DATE'), text(labels, 340, 20, 'SCALE'));
    expect(findOwnTitleBlock(labels, null)).toMatchObject({ status: 'unsure', kind: 'drawn' });
    const info = part();
    info.blocks.INFO = block('INFO', [], [['A', 'A'], ['B', 'B'], ['DATE', 'Date']]);
    info.entities.push(insert(info, 'INFO', 300, 0));
    expect(findOwnTitleBlock(info, null)).toMatchObject({ status: 'unsure', kind: 'attributes' });
  });

  it('10. a title block on a layer that is off or does not plot is not printed: none', () => {
    const doc = part();
    doc.layers.push({ ...doc.layers[0], name: 'TB-OFF', visible: false }, { ...doc.layers[0], name: 'TB-NOPLOT', printable: false });
    doc.entities.push(...box(doc, 220, 0, 180, 40, 'TB-OFF'), text(doc, 222, 32, 'TITLE', 2.5, 'TB-OFF'), text(doc, 312, 32, 'DWG NO.', 2.5, 'TB-OFF'),
      text(doc, 222, 12, 'DRAWN', 2.5, 'TB-NOPLOT'), text(doc, 312, 12, 'SCALE', 2.5, 'TB-NOPLOT'));
    expect(findOwnTitleBlock(doc, null).status).toBe('none');
  });

  it('11. Chinese labels in a drawn title block: found', () => {
    const doc = part();
    doc.entities.push(...box(doc, 220, 0, 180, 40), line(doc, 220, 20, 400, 20), line(doc, 310, 0, 310, 40),
      text(doc, 222, 32, '图名'), text(doc, 312, 32, '图号'), text(doc, 222, 12, '比例'), text(doc, 312, 12, '日期'));
    expect(findOwnTitleBlock(doc, null)).toMatchObject({ status: 'found', kind: 'drawn' });
  });
});

describe('imported sheets: the drawing\'s own title block turns Desk2D\'s off', () => {
  it('a sheet that shows a model with a title block block starts without Desk2D\'s; a plain one keeps it', () => {
    const doc = part();
    doc.blocks.TITLEBLOCK = block('TITLEBLOCK', box(doc, 0, 0, 100, 30), [['TITLE', 'Title']]);
    doc.entities.push(insert(doc, 'TITLEBLOCK', 300, 0));
    const sheets: LayoutConfig[] = [{ ...doc.layouts[0], id: 'S1', showTitleBlock: true, paperEntities: [], viewports: [] }];
    applyOwnTitleBlockDefault(doc, sheets);
    expect(sheets[0].showTitleBlock).toBe(false);
    const plain = part();
    const plainSheets: LayoutConfig[] = [{ ...plain.layouts[0], id: 'S1', showTitleBlock: true, paperEntities: [], viewports: [] }];
    applyOwnTitleBlockDefault(plain, plainSheets);
    expect(plainSheets[0].showTitleBlock).toBe(true);
  });

  it('a DXF from another program with the title block in model space and a sheet opens without Desk2D\'s', () => {
    const g = (...kv: (string | number)[]) => kv.map(String).join('\n') + '\n';
    const ln = (x1: number, y1: number, x2: number, y2: number) => g(0, 'LINE', 8, '0', 10, x1, 20, y1, 30, 0, 11, x2, 21, y2, 31, 0);
    const dxf = g(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1015', 9, '$INSUNITS', 70, 4, 0, 'ENDSEC') +
      g(0, 'SECTION', 2, 'BLOCKS', 0, 'BLOCK', 8, '0', 2, 'SCHRIFTFELD', 70, 2, 10, 0, 20, 0, 30, 0, 3, 'SCHRIFTFELD') + ln(0, 0, 180, 0) + ln(180, 0, 180, 40) +
      g(0, 'ATTDEF', 8, '0', 10, 2, 20, 30, 30, 0, 40, 3, 1, '', 3, 'Benennung', 2, 'BENENNUNG', 70, 0, 0, 'ENDBLK', 8, '0') +
      g(0, 'BLOCK', 8, '0', 2, '*Paper_Space', 70, 0, 10, 0, 20, 0, 30, 0, 0, 'TEXT', 8, '0', 10, 20, 20, 250, 30, 0, 40, 3, 1, 'NOTE', 0, 'ENDBLK', 8, '0', 0, 'ENDSEC') +
      g(0, 'SECTION', 2, 'ENTITIES') + ln(0, 0, 200, 0) + ln(200, 0, 200, 100) +
      g(0, 'INSERT', 8, '0', 66, 1, 2, 'SCHRIFTFELD', 10, 250, 20, 0, 30, 0, 0, 'ATTRIB', 8, '0', 10, 252, 20, 30, 30, 0, 40, 3, 1, 'Halter', 2, 'BENENNUNG', 70, 0, 0, 'SEQEND', 8, '0') +
      g(0, 'ENDSEC', 0, 'EOF');
    const parsed = parseDxf(dxf, 'halter.dxf') as unknown as { document?: CadDocument } & CadDocument;
    const doc = parsed.document ?? parsed;
    expect(doc.layouts.length).toBeGreaterThan(0);
    expect(doc.layouts.every((l) => l.showTitleBlock === false)).toBe(true);
  });
});
