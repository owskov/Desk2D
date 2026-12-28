import { expect, it } from 'vitest';
import { createBlankDocument, type CadEntity } from '@core/types';
import { makeBaseProps } from '@core/entityOps';
import { laserDxfDocument, laserFileDocument, laserLayerOptions } from './laserFile';
import { laserSelection } from './laserSelection';
import { parseDxf } from './parser';
import { writeDxf } from './writer';

function plates() {
  const doc = createBlankDocument('Plates', 'mm');
  for (const name of ['CUT', 'SCORE', 'FOLD', 'OFF_LAYER', 'FROZEN', 'EMPTY']) {
    doc.layers.push({ ...doc.layers[0], name, printable: name !== 'SCORE', visible: name !== 'OFF_LAYER', frozen: name === 'FROZEN' });
  }
  const base = makeBaseProps(doc);
  for (const x of [0, 200]) {
    doc.entities.push({ ...base, id: 'p' + x, layer: 'CUT', type: 'polyline', closed: true,
      vertices: [{ x, y: 0 }, { x: x + 160, y: 0 }, { x: x + 160, y: 100 }, { x, y: 100 }] });
    for (const [i, layer] of ['score', 'FOLD', 'OFF_LAYER', 'FROZEN'].entries()) {
      doc.entities.push({ ...base, id: layer + x, layer, type: 'line', p1: { x: x + 12, y: 12 + i }, p2: { x: x + 148, y: 88 } });
    }
  }
  return doc;
}

it('physically removes omitted paths from both parts without altering ordinary DXF', () => {
  const doc = plates();
  const before = writeDxf(doc);
  const copy = laserFileDocument(doc, false, new Set(['SCORE', 'OFF_LAYER', 'FROZEN']));
  const file = writeDxf(laserDxfDocument(copy, false));
  expect(parseDxf(file).entities.map(e => e.layer)).toEqual(['CUT', 'FOLD', 'CUT', 'FOLD']);
  expect(file).not.toMatch(/\n(?:score|OFF_LAYER|FROZEN)\r?\n/i);
  expect(writeDxf(doc)).toBe(before);
  expect(laserLayerOptions(doc).map(l => [l.name, l.included])).toEqual([
    ['CUT', true], ['SCORE', false], ['FOLD', true], ['OFF_LAYER', false], ['FROZEN', false],
  ]);
});

it('includes an explicitly enabled mark only in the selected part, with visible output flags', () => {
  const doc = plates();
  doc.layers.find(l => l.name === 'SCORE')!.visible = false;
  const copy = laserFileDocument(doc, true, new Set(['FOLD', 'OFF_LAYER', 'FROZEN']));
  const scope = laserSelection(copy, new Set(['p200']));
  expect(scope.whole.parts).toBe(2);
  const file = parseDxf(writeDxf(laserDxfDocument(scope.selected!.doc, false)));
  expect(file.entities).toMatchObject([{ layer: 'CUT', vertices: [{ x: 200 }, { x: 360 }, { x: 360 }, { x: 200 }] },
    { type: 'line', p1: { x: 212, y: 12 }, p2: { x: 348, y: 88 } }]);
  expect(file.layers.find(l => l.name === 'SCORE')).toMatchObject({ printable: true, visible: true });
  expect(doc.layers.find(l => l.name === 'SCORE')).toMatchObject({ printable: false, visible: false });
  expect(laserSelection(laserFileDocument(doc, true, new Set(['CUT'])), new Set(['p200'])).selected).toBeNull();
});

it('applies the same exclusions to block contents, hidden objects, sheets and referenced drawings', () => {
  const doc = plates();
  const [cut, score, fold] = doc.entities;
  const base = makeBaseProps(doc);
  const position = { x: 0, y: 0 };
  doc.blocks.P = { name: 'P', basePoint: position, entities: [cut, score, { ...fold, visible: false }] };
  doc.entities = [
    { ...base, id: 'p', type: 'insert', blockName: 'P', position, rotation: 0, scaleX: 1, scaleY: 1 },
    { ...base, id: 'ref', type: 'xref', position, layers: [{ ...doc.layers.find(l => l.name === 'CUT')!, printable: false }], entities: [cut] } as CadEntity,
  ];
  doc.layouts[0].paperEntities = [score, fold];
  const copy = laserFileDocument(doc, true, new Set(['SCORE']));
  expect(copy.blocks.P.entities).toEqual([cut]);
  expect(copy.layouts[0].paperEntities).toEqual([fold]);
  expect(copy.entities.flatMap(e => e.type === 'xref' ? e.entities : [])).toEqual([]);
  expect(doc.blocks.P.entities).toHaveLength(3);
});
