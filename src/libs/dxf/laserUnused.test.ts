import { expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps } from '@core/index';
import { laserDxfDocument } from './laserFile';
import { parseDxf } from './parser';
import { writeDxf } from './writer';

// Synthetic plate with a repeated, nested insert and the definition left over after an explode.
function plate() {
  const doc = createBlankDocument('Plate', 'mm');
  doc.layers = ['0', 'CUT', 'HOLES', 'EMPTY', 'OLD'].map(name => ({ ...doc.layers[0], name }));
  doc.currentLayer = 'EMPTY';
  doc.settings.dimLayer = 'OLD';
  const basePoint = { x: 0, y: 0 };
  const hole = { ...makeBaseProps(doc), type: 'circle' as const, layer: 'HOLES', center: { x: 12, y: 8 }, radius: 3 };
  const insert = { ...makeBaseProps(doc), type: 'insert' as const, layer: 'CUT', blockName: 'HOLE',
    position: basePoint, scaleX: 1, scaleY: 1, rotation: 0 };
  doc.blocks.HOLE = { name: 'HOLE', basePoint, entities: [hole] };
  doc.blocks.PAIR = { name: 'PAIR', basePoint, entities: [insert, { ...insert, id: 'second', position: { x: 50, y: 0 } }] };
  doc.blocks.UNUSED = { name: 'UNUSED', basePoint, entities: [
    { ...hole, id: 'old', layer: 'OLD' }, { ...hole, id: 'duplicate', layer: 'OLD' },
  ] };
  doc.entities = [{ ...insert, id: 'pair', blockName: 'PAIR' }];
  return doc;
}

it('omits empty layers and abandoned definitions from the laser DXF only, including unused editing defaults', () => {
  const doc = plate();
  const original = structuredClone(doc);
  const full = writeDxf(doc);
  expect(full).toContain('UNUSED');
  const copy = laserDxfDocument(doc, false);
  expect(copy.entities).toEqual(doc.entities);
  expect(copy.blocks).toEqual({ PAIR: doc.blocks.PAIR, HOLE: doc.blocks.HOLE });
  expect(copy.layers.map(l => l.name)).toEqual(['0', 'CUT', 'HOLES']);
  const raw = writeDxf(copy);
  expect(raw).not.toMatch(/\n(?:EMPTY|UNUSED|OLD)\r?\n/);
  const reopened = parseDxf(raw);
  expect(Object.keys(reopened.blocks).sort()).toEqual(['HOLE', 'PAIR']);
  expect(reopened.blocks.PAIR.entities.map(e => e.type === 'insert' && e.position.x)).toEqual([0, 50]);
  expect(reopened.blocks.HOLE.entities).toMatchObject([{ type: 'circle', center: { x: 12, y: 8 }, radius: 3, layer: 'HOLES' }]);
  expect(doc).toEqual(original);
  expect(writeDxf(doc)).toBe(full);
});

it('keeps definitions and layers needed only on retained sheets', () => {
  const doc = plate();
  doc.layouts[0].paperEntities = doc.entities;
  doc.entities = [];
  expect(Object.keys(laserDxfDocument(doc, false).blocks)).toEqual([]);
  const paper = laserDxfDocument(doc, true);
  expect(Object.keys(paper.blocks).sort()).toEqual(['HOLE', 'PAIR']);
  expect(paper.layers.map(l => l.name)).toEqual(['0', 'CUT', 'HOLES']);
});
