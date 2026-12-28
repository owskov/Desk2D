import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadUnit, type PolylineEntity, type DimensionEntity } from '@core/index';
import { mmPerUnit } from '@core/v4SymbolLibrary';
import { serializeProject, deserializeProject } from '@export/projectIO';
import { writeDxf } from '@dxf/writer';
import { parseDxf } from '@dxf/parser';
import { parseDwg } from '../libs/dwg/reader';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { extractNestableParts } from '@cam/nestingEngine';
import { closeFromProperties, planPolylineClose } from './polylineClose';

function plate(gap: number, unit: CadUnit = 'mm') {
  const d = createBlankDocument('Plate', unit);
  const k = mmPerUnit(unit);
  const p: PolylineEntity = {
    ...makeBaseProps(d), type: 'polyline', closed: false,
    vertices: [[120, 80], [0, 80], [0, 0], [120, 0], [120, 80 - gap]].map(([x, y]) => ({ x: x / k, y: y / k })),
  };
  d.entities.push(p);
  return { d, p };
}

describe('Closed in Properties', () => {
  it.each(['mm', 'cm', 'm', 'in', 'ft'] as const)('uses the same physical boundaries in %s', unit => {
    for (const gap of [0, 0.3, 0.4999, 0.5, 0.5001, 5, 5.0001]) {
      const { d, p } = plate(gap, unit);
      const automatic = closeFromProperties(d, p);
      if (gap <= 0.5) {
        expect(automatic.entities[0]).toEqual({ ...p, vertices: p.vertices.slice(0, -1), closed: true });
      } else {
        expect(automatic).toBe(d);
        expect(planPolylineClose(d, p).kind).toBe('ask');
        expect(closeFromProperties(d, p, 'segment').entities[0]).toEqual({ ...p, closed: true });
        const merged = closeFromProperties(d, p, 'merge');
        if (gap <= 5) expect(merged.entities[0]).toMatchObject({ closed: true, vertices: p.vertices.slice(0, -1) });
        else expect(merged).toBe(d);
      }
      expect(p.closed).toBe(false);
      expect(p.vertices).toHaveLength(5);
    }
  });

  it('keeps ordinary closing edges and never silently replaces a bevel or short return', () => {
    const { d, p } = plate(0.3);
    p.vertices[4].x -= 0.1;
    expect(closeFromProperties(d, p)).toBe(d);
    p.vertices.splice(4, 0, { x: 120, y: 79.6 });
    expect(closeFromProperties(d, p, 'merge')).toBe(d);
    expect(closeFromProperties(d, p, 'segment').entities[0]).toEqual({ ...p, closed: true });
    p.vertices.length = 3;
    expect(closeFromProperties(d, p).entities[0]).toEqual({ ...p, closed: true });
  });

  it('respects fixed points, locked layers and stale choices', () => {
    const { d, p } = plate(1);
    expect(closeFromProperties(d, { ...p }, 'merge')).toBe(d);
    d.constraints = [{ id: 'a', kind: 'fix', category: 'geometric', entityIds: [p.id], pointIndices: [1] }];
    expect(closeFromProperties(d, p, 'merge')).toBe(d);
    d.constraints = [];
    d.layers.find(l => l.name === p.layer)!.locked = true;
    expect(closeFromProperties(d, p, 'segment')).toBe(d);
  });

  it('rebinds dimensions on the removed vertex, retaining the object identity and short interior edges', () => {
    const { d, p } = plate(0.3);
    p.vertices.splice(1, 0, { x: 119.94, y: 80 });
    const dim = { ...makeBaseProps(d), type: 'dimension', p1: p.vertices[5],
      assocRef1: { entityId: p.id, pointRole: 'vertex', vertexIndex: 5 } } as DimensionEntity;
    d.entities.push(dim);
    const next = closeFromProperties(d, p);
    expect(next.entities[0]).toMatchObject({ id: p.id, vertices: p.vertices.slice(0, -1) });
    expect(next.entities[1]).toMatchObject({ p1: p.vertices[0], assocRef1: { entityId: p.id, vertexIndex: 0 } });
  });

  it('does not reshape a terminal arc', () => {
    const { d, p } = plate(0.3);
    p.vertices[3].bulge = 0.25;
    expect(closeFromProperties(d, p)).toBe(d);
    expect(closeFromProperties(d, p, 'merge')).toBe(d);
    expect(closeFromProperties(d, p, 'segment').entities[0]).toEqual({ ...p, closed: true });
  });

  it('keeps an internal arc and an intentional short edge across file formats', async () => {
    const { d, p } = plate(0.3);
    p.vertices[1].bulge = 0.25;
    p.vertices.splice(1, 0, { x: 119.94, y: 80 });
    const closed = closeFromProperties(d, p);
    for (const doc of [
      deserializeProject(serializeProject(closed)), parseDxf(writeDxf(closed)),
      (await parseDwg(serializeDrawingDwg(closed).bytes, 'plate.dwg')).doc,
    ]) {
      const poly = doc.entities[0] as PolylineEntity;
      expect(poly.vertices).toHaveLength(5);
      expect(poly.vertices[2].bulge).toBeCloseTo(0.25);
      expect(poly.vertices[0].x - poly.vertices[1].x).toBeCloseTo(0.06);
      expect(extractNestableParts(doc).parts).toHaveLength(1);
    }
  });

  it.each([0.3, 1])('reopens a single four-edge cutting contour after closing %s mm', async gap => {
    const { d, p } = plate(gap);
    const closed = closeFromProperties(d, p, gap > 0.5 ? 'merge' : undefined);
    for (const doc of [
      deserializeProject(serializeProject(closed)), parseDxf(writeDxf(closed)),
      (await parseDwg(serializeDrawingDwg(closed).bytes, 'plate.dwg')).doc,
    ]) {
      const vertices = p.vertices.slice(0, 4);
      expect(doc.entities[0]).toMatchObject({ closed: true, vertices });
      const { parts } = extractNestableParts(doc);
      expect(parts).toHaveLength(1);
      expect(parts[0].grossArea).toBeCloseTo(9600);
      expect(parts[0].outerPolygon).toHaveLength(4);
      expect(parts[0].outerEntities).toMatchObject([{ closed: true, vertices }]);
    }
  });
});
