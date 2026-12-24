import { beforeAll, describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, tUi } from '@core/i18n';
import { inspectDxfExport } from '@dxf/writer';
import { parseDwg } from '@dwg/reader';
import { dwgLossQuestionWithLinks, saveDetail } from './saveNotice';
import { serializeDrawingDwg } from './drawingDwg';

/**
 * maal-kobling-dxf-dwg-01, Krav 5: an associative dimension DXF or DWG cannot keep linked (its point is on an object
 * the file has no link for, or it is in a block) is named before the save, in the question that is already asked.
 */

function drawing(extra: (base: ReturnType<typeof makeBaseProps>) => CadEntity[] = () => []): CadDocument {
  const doc = createBlankDocument();
  const base = makeBaseProps(doc);
  doc.entities = [
    { ...base, id: 'edge', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 40, y: 0 } },
    // Linked to both ends of the line: DXF and DWG keep this one.
    { ...base, id: 'kept', type: 'dimension', dimType: 'linear', linearDir: 'horizontal',
      p1: { x: 0, y: 0 }, p2: { x: 40, y: 0 }, textPos: { x: 20, y: -10 },
      assocRef1: { entityId: 'edge', pointRole: 'p1' }, assocRef2: { entityId: 'edge', pointRole: 'p2' } },
    ...extra(base),
  ] as CadEntity[];
  return doc;
}

/** A dimension whose second point is on a text: no file format can point there. */
const onText = (base: ReturnType<typeof makeBaseProps>) => [
  { ...base, id: 'label', type: 'text', position: { x: 40, y: 30 }, text: 'A', height: 2.5, rotation: 0 },
  { ...base, id: 'lost', type: 'dimension', dimType: 'linear', linearDir: 'horizontal',
    p1: { x: 0, y: 0 }, p2: { x: 40, y: 30 }, textPos: { x: 20, y: 40 },
    assocRef1: { entityId: 'edge', pointRole: 'p1' }, assocRef2: { entityId: 'label', pointRole: 'vertex', vertexIndex: 0 } },
] as CadEntity[];

describe('save note for dimension links that cannot be kept', () => {
  beforeAll(async () => { await Promise.all(SUPPORTED_APP_LANGUAGES.map(loadAppLanguage)); });

  it('says nothing when every link is kept', () => {
    const doc = drawing();
    expect(serializeDrawingDwg(doc).notices.filter(n => n.startsWith('Dimension links'))).toEqual([]);
    expect(dwgLossQuestionWithLinks(serializeDrawingDwg(doc).notices, 'en')).toBeNull();
    expect(inspectDxfExport(doc, 'en').arrayNotice).toBeUndefined();
  });

  it('names the dimension in the DWG question, and saves it as a fixed dimension', async () => {
    const doc = drawing(onText);
    const { bytes, notices } = serializeDrawingDwg(doc);
    expect(notices).toContain('Dimension links not kept (1)');
    const q = dwgLossQuestionWithLinks(notices, 'en')!;
    expect(q.message).toBe(tUi('dimLinkLoss.dwgAsk.one', 'en'));
    expect(q.alsoF2d).toBe(tUi('dwgAsk.alsoF2d', 'en'));
    // The one that can be kept still follows its line; the other is a fixed dimension, with its value.
    const back = (await parseDwg(bytes, 'links.dwg')).doc.entities.filter(e => e.type === 'dimension');
    expect(back.filter(e => e.type === 'dimension' && e.assocRef1)).toHaveLength(1);
    expect(back).toHaveLength(2);
  });

  it('is one sentence in the question that is asked anyway, in every language', () => {
    const doc = drawing(onText);
    doc.layerStates = [{ name: 'Print', layers: {} } as never];
    const notices = serializeDrawingDwg(doc).notices;
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const q = dwgLossQuestionWithLinks(notices, lang)!;
      const sentence = tUi('dimLinkLoss.dwgAsk.one', lang);
      expect(sentence).not.toBe('dimLinkLoss.dwgAsk.one');
      expect(q.message.endsWith(sentence)).toBe(true);
      expect(q.message.startsWith(sentence)).toBe(false); // the layer states come first
      expect(q.message.split(sentence)).toHaveLength(2);
      // Not counted again as unnamed "other Desk2D data".
      expect(q.message).not.toContain(tUi('dwgAsk.other', lang));
      expect(saveDetail('Dimension links not kept (1)', lang)).toBe(tUi('dimLinkLoss.log.one', lang));
    }
  });

  it('counts dimensions in blocks, which keep no link', () => {
    const doc = drawing();
    const base = makeBaseProps(doc);
    doc.blocks = { ...doc.blocks, PART: { name: 'PART', basePoint: { x: 0, y: 0 }, entities: [
      { ...base, id: 'bl', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
      { ...base, id: 'bd', type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 },
        textPos: { x: 5, y: -5 }, assocRef1: { entityId: 'bl', pointRole: 'p1' }, assocRef2: { entityId: 'bl', pointRole: 'p2' } },
    ] as CadEntity[] } } as CadDocument['blocks'];
    expect(serializeDrawingDwg(doc).notices).toContain('Dimension links not kept (1)');
    expect(inspectDxfExport(doc, 'da').arrayNotice).toBe(tUi('dimLinkLoss.dxf.one', 'da'));
  });

  it('says it before a DXF save too', () => {
    const many = drawing((base) => [...onText(base), ...onText(base).map(e => ({ ...e, id: e.id + '2' }))].map(e =>
      e.type === 'dimension' && e.id === 'lost2' ? { ...e, assocRef2: { entityId: 'label2', pointRole: 'vertex', vertexIndex: 0 } } : e) as CadEntity[]);
    const { notes, arrayNotice } = inspectDxfExport(many, 'de');
    expect(arrayNotice).toBe(tUi('dimLinkLoss.dxf.many', 'de').replace('{n}', '2'));
    expect(notes).toContain(arrayNotice!.replace(/[.。]$/, ''));
  });
});
