import { expect, it } from 'vitest';
import { createBlankDocument, type CadEntity } from '@core/types';
import { makeBaseProps } from '@core/entityOps';
import { laserSelection, retainLaserBlocks } from './laserSelection';
import { hasPotentialOpenPaths, laserFileDocument, withoutLaserFileExtras } from './laserFile';
import { parseDxf } from './parser';
import { writeDxf } from './writer';

function signs() {
  const doc = createBlankDocument('Signs', 'mm');
  const base = makeBaseProps(doc);
  const outline = (id: string, x: number, w: number, h: number): CadEntity => ({
    ...base, id, type: 'polyline', closed: true,
    vertices: [{ x, y: 0 }, { x: x + w, y: 0 }, { x: x + w, y: h }, { x, y: h }],
  });
  const hole = (x: number): CadEntity => ({ ...base, id: 'h' + x, type: 'circle', center: { x, y: 50 }, radius: 12 });
  doc.entities = [
    outline('large', 0, 320, 180), ...[35, 85, 135, 185, 235, 285].map(hole),
    { ...base, id: 'label', layer: 'ENGRAVE', type: 'text', position: { x: 45, y: 110 }, text: 'LASER 06', height: 18, rotation: 0, align: 'left' },
    outline('small', 400, 110, 110), hole(450),
  ];
  return doc;
}

it('reopens one sign with its six holes and engraving, leaving the other sign in the original', () => {
  const doc = signs();
  const scope = laserSelection(doc, new Set(['large']));
  expect(scope.whole).toEqual({ parts: 2, holes: 7 });
  expect(scope.selected).toMatchObject({ parts: 1, holes: 6, addedHoles: 6 });
  const back = parseDxf(writeDxf(withoutLaserFileExtras(scope.selected!.doc)));
  expect(back.entities.map(e => e.type)).toEqual(['polyline', ...Array(6).fill('circle'), 'text']);
  expect(back.entities[7]).toMatchObject({ text: 'LASER 06', layer: 'ENGRAVE' });
  expect(doc.entities).toHaveLength(10);
});

it('distinguishes open paths from part counts, including when both choices have the same count', () => {
  const doc = signs();
  const arc: CadEntity = { ...makeBaseProps(doc), id: 'arc', type: 'arc', center: { x: 0, y: 0 },
    radius: 400, startAngle: 0.8, endAngle: 2.4 };
  const ids = new Set(doc.entities.map(e => e.id));
  doc.entities.push(arc);
  const { whole, selected } = laserSelection(doc, ids);
  expect(selected?.parts).toBe(whole.parts);
  expect(hasPotentialOpenPaths(doc)).toBe(true);
  expect(hasPotentialOpenPaths(selected!.doc)).toBe(false);
  expect(hasPotentialOpenPaths({ ...doc, entities: [arc] })).toBe(true);
  expect(parseDxf(writeDxf(withoutLaserFileExtras(doc))).entities.at(-1)).toMatchObject({ type: 'arc', radius: 400 });
  arc.layer = 'GUIDE';
  expect(hasPotentialOpenPaths(laserFileDocument(doc, false, new Set(['GUIDE'])))).toBe(false);
});

it('offers a selected arc with or without a part and never adds its neighbours', () => {
  const doc = signs();
  doc.entities.push({ ...makeBaseProps(doc), id: 'arc', type: 'arc', center: { x: 0, y: 0 },
    radius: 400, startAngle: 0.8, endAngle: 2.4 });
  const before = structuredClone(doc);
  const both = laserSelection(doc, new Set(['large', 'arc']));
  expect(both.whole).toEqual({ parts: 2, holes: 7 });
  expect(both.wholeOpen).toBe(1);
  expect(both.selected).toMatchObject({ parts: 1, holes: 6, open: 0 });
  expect(both.withOpen).toMatchObject({ parts: 1, holes: 6, open: 1 });
  expect(both.withOpen!.doc.entities.map(e => e.id)).toEqual([...both.selected!.doc.entities.map(e => e.id), 'arc']);
  const only = laserSelection(doc, new Set(['arc']));
  expect(only.selected).toBeNull();
  expect(only.withOpen).toMatchObject({ parts: 0, holes: 0, open: 1 });
  expect(parseDxf(writeDxf(only.withOpen!.doc)).entities).toMatchObject([{ type: 'arc', radius: 400 }]);
  expect(doc).toEqual(before);
});

it('carries loose engraving and ordinary text, and does not add the same hole twice', () => {
  const doc = signs();
  doc.entities[7].layer = '0';
  doc.entities.push({ ...makeBaseProps(doc), id: 'mark', layer: 'ENGRAVE', type: 'line', p1: { x: 30, y: 90 }, p2: { x: 60, y: 90 } });
  const { selected } = laserSelection(doc, new Set(['large', 'h35']));
  expect(selected?.addedHoles).toBe(5);
  expect(selected?.doc.entities.map(e => e.id)).toEqual(['large', 'h35', 'h85', 'h135', 'h185', 'h235', 'h285', 'label', 'mark']);
  const explicit = laserSelection(doc, new Set(['large', 'mark']));
  expect(explicit.withOpen?.doc.entities).toEqual(selected?.doc.entities);
  expect(explicit.selected?.doc.entities.some(e => e.id === 'mark')).toBe(false);
});

it('does not silently switch to the full drawing for dimensions or guides', () => {
  const doc = signs();
  doc.entities.push({ ...makeBaseProps(doc), id: 'guide', type: 'line', layer: 'DEFPOINTS', p1: { x: 0, y: 0 }, p2: { x: 900, y: 0 } },
    { id: 'dim', type: 'dimension', layer: 'DIMENSIONS' } as CadEntity);
  expect(laserSelection(doc, new Set(['guide', 'dim'])).selected).toBeNull();
  expect(laserSelection(doc, new Set(['guide', 'dim'])).withOpen).toBeNull();
});

it('expands one edge of a chain and leaves detached block definitions out of the copy', () => {
  const doc = signs();
  const vertices = [{ x: 0, y: 0 }, { x: 320, y: 0 }, { x: 320, y: 180 }, { x: 0, y: 180 }];
  doc.entities.splice(0, 1, ...vertices.map((p1, i) => ({
    ...makeBaseProps(doc), type: 'line' as const, id: 'edge' + i, p1, p2: vertices[(i + 1) % 4],
  })));
  doc.blocks.UNUSED = { name: 'UNUSED', basePoint: vertices[0], entities: doc.entities.slice(-2) };
  const { selected } = laserSelection(doc, new Set(['edge1']));
  expect(laserSelection(doc, new Set(['edge1'])).withOpen).toBeNull();
  expect(selected).toMatchObject({ parts: 1, holes: 6 });
  expect(selected?.doc.entities.filter(e => e.type === 'line')).toHaveLength(4);
  expect(retainLaserBlocks(selected!.doc).blocks).toEqual({});
});

it('counts inserts in their own positions and reopens only the selected instance without its dimension', () => {
  const doc = signs();
  const basePoint = { x: 0, y: 0 };
  doc.blocks.SIGN = { name: 'SIGN', basePoint, entities: [
    ...doc.entities.slice(0, 8),
    { ...makeBaseProps(doc), type: 'dimension', dimType: 'linear', p1: basePoint, p2: { x: 320, y: 0 }, textPos: { x: 160, y: -25 } } as CadEntity,
  ] };
  doc.entities = [0, 500].map(x => ({ ...makeBaseProps(doc), type: 'insert', blockName: 'SIGN',
    id: 'sign' + x, position: { x, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 }));
  const { selected, whole } = laserSelection(doc, new Set(['sign500']));
  expect(whole).toEqual({ parts: 2, holes: 12 });
  expect(selected).toMatchObject({ parts: 1, holes: 6 });
  const back = parseDxf(writeDxf(withoutLaserFileExtras(selected!.doc)));
  expect(back.entities).toHaveLength(1);
  expect(back.entities[0]).toMatchObject({ type: 'insert', position: { x: 500, y: 0 } });
  expect(back.blocks.SIGN.entities.map(e => e.type)).toEqual(['polyline', ...Array(6).fill('circle'), 'text']);
});
