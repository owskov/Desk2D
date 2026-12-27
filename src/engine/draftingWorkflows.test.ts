import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, pickBestEntity, type PolylineEntity } from '@core/index';
import { fitPlotViewport } from '@core/paperSheet';
import { extractNestableParts, nestParts2D } from '@cam/nestingEngine';
import { insertStandardPartInDocument } from '@niche/standardParts';
import { createRoomAreaTag } from '@niche/nicheOps';
import { traceImageUnderlayEntity } from '@export/v4Export';
import { parseDxf } from '@dxf/parser';
import { handleCommandInput, handleCommandPoint, startCommand } from './commandRunner';

function fixture() {
  let doc = createBlankDocument();
  const rect = (x: number, y: number, w: number, h: number, layer = '0'): PolylineEntity => ({
    ...makeBaseProps(doc), type: 'polyline', layer, closed: true,
    vertices: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
  });
  const run = (name: string, ...args: (string | [number, number])[]) => {
    let result = startCommand(name, doc, new Set());
    for (const arg of args) {
      expect(result.nextState, result.logs?.join(' ')).toBeTruthy();
      result = typeof arg === 'string' ? handleCommandInput(result.nextState!, arg, doc, null, 0)
        : handleCommandPoint(result.nextState!, { x: arg[0], y: arg[1] }, doc, 0.1);
      if (result.docPatch) doc = result.docPatch(doc);
    }
    return result;
  };
  return { get doc() { return doc; }, rect, run };
}

describe('Drafting workflows', () => {
  it('opens both finger notches without exploding a closed polyline', () => {
    const f = fixture();
    f.doc.entities.push(f.rect(93, 114, 234, 32));
    f.run('OFFSET', '3', [240, 146], [240, 165]);
    for (const y of [149, 111]) f.doc.entities.push({ ...makeBaseProps(f.doc), type: 'circle', center: { x: 240, y }, radius: 14 });
    const result = f.run('TRIM', 'Boundary', [200, 149], [240, 135], [240, 149],
      'Boundary', [200, 111], [240, 125], [240, 111]);
    expect(result.logs?.join(' ')).toMatch(/Trimmed|Split object into 2 pieces/);
    expect(f.doc.entities.filter(e => e.type === 'arc')).toHaveLength(2);
    for (const arc of f.doc.entities.filter(e => e.type === 'arc')) {
      for (const angle of [arc.startAngle, arc.endAngle]) expect(Math.sin(angle)).toBeCloseTo(0);
    }
    const paths = f.doc.entities.filter(e => e.type === 'polyline').filter(e => !e.closed);
    expect(paths).toHaveLength(2);
    for (const p of paths) {
      expect(p.closed).toBe(false);
      for (const end of [p.vertices[0], p.vertices[p.vertices.length - 1]]) expect(Math.abs(end.x - 240)).toBeCloseTo(14);
    }
  });

  it('remembers slot width independently from wall width and respects offset layer choice', () => {
    const f = fixture();
    const wall = f.doc.settings.mlineWidth;
    f.run('SLOT', 'W', '12', [0, 0], [30, 0]);
    expect(f.run('SLOT').nextState?.numbers?.[0]).toBe(12);
    expect(f.doc.settings.mlineWidth).toBe(wall);
    f.doc.entities = [f.rect(0, 0, 100, 100)];
    f.doc.layers.push({ ...f.doc.layers[0], name: 'Fold' });
    f.doc.currentLayer = 'Fold';
    f.run('OFFSET', '5', [50, 0], [50, 10]);
    expect(f.doc.entities[1].layer).toBe('0');
    f.run('OFFSET', 'Current', '3', [50, 0], [50, -10]);
    expect(f.doc.entities[2].layer).toBe('Fold');
  });

  it('picks the block interior and marks a transformed bore without exploding the block', () => {
    const f = fixture();
    const origin = { x: 0, y: 0 };
    f.doc.blocks.Part = { name: 'Part', basePoint: origin, entities: [f.rect(-50, -50, 100, 100),
      { ...makeBaseProps(f.doc), type: 'circle', center: origin, radius: 5 }] };
    const position = { x: 200, y: 300 };
    f.doc.entities.push({ ...makeBaseProps(f.doc), type: 'insert', blockName: 'Part', position, rotation: 1, scaleX: 2, scaleY: 2 });
    expect(pickBestEntity(f.doc, position, 1, undefined, true)?.type).toBe('insert');
    f.run('CENTERMARK', [210, 300]);
    expect(f.doc.entities.map(e => e.type)).toEqual(['insert', 'line', 'line']);
  });

  it('marks both the pitch circle and keyed bore on an intact spur gear', () => {
    const { doc } = insertStandardPartInDocument(createBlankDocument(), {
      kind: 'din867-gear', gearModule: 3, gearTeeth: 24, boreDiameter: 20, includeKeyway: true,
    });
    for (const y of [36, -10]) {
      const state = startCommand('CENTERMARK', doc, new Set()).nextState!;
      const result = handleCommandPoint(state, { x: 0, y }, doc, 0.1);
      const marked = result.docPatch!(doc);
      expect(marked.entities.map(e => e.type)).toEqual(['insert', 'line', 'line']);
      const cross = marked.entities[1];
      if (cross.type === 'line') expect(Math.hypot(cross.p1.x, cross.p1.y)).toBeCloseTo(Math.abs(y) * 1.18);
    }
  });

  it('keeps fold paths with the blank and preserves real holes', () => {
    const f = fixture();
    f.doc.entities.push(f.rect(0, 0, 300, 200), f.rect(20, 20, 260, 160, 'CREASE_FOLD'), f.rect(60, 60, 20, 20));
    const { parts } = extractNestableParts(f.doc, undefined, { attachMarkings: true });
    expect(parts).toHaveLength(1);
    expect(parts[0].markingEntities?.map(e => e.layer)).toContain('CREASE_FOLD');
    expect(parts[0].netArea).toBeCloseTo(59600);
    const out = nestParts2D(f.doc, f.doc.entities.map(e => e.id), {
      sheetWidth: 650, sheetHeight: 450, outputLayer: 'NESTED', quantities: { [parts[0].id]: 2 },
    });
    expect(out.placedCount).toBe(2);
    expect(out.addedEntities.filter(e => e.layer === 'CREASE_FOLD')).toHaveLength(2);
  });

  it('ignores display fixtures when measuring floor area', () => {
    const f = fixture();
    f.doc.layers.push({ ...f.doc.layers[0], name: 'DISPLAY_WALL' });
    f.doc.entities.push(f.rect(0, 0, 6000, 4000), f.rect(500, 300, 1600, 800, 'DISPLAY_WALL'));
    expect(createRoomAreaTag(f.doc, { x: 3000, y: 2000 }).formattedArea).toContain('24.00');
  });

  it('keeps the traced subject without manufacturing a cut path at the clip frame', () => {
    const f = fixture();
    const rgba = new Uint8ClampedArray(40 * 40 * 4);
    for (let i = 0; i < 1600; i++) {
      const inside = i % 40 >= 15 && i % 40 < 25 && i >= 600 && i < 1000;
      rgba.set(inside ? [255, 255, 255, 255] : [0, 0, 0, 255], i * 4);
    }
    const result = traceImageUnderlayEntity(f.doc, {
      ...makeBaseProps(f.doc), type: 'image', position: { x: 0, y: 0 }, rotation: 0, width: 40, height: 40,
      name: 'sample', dataUrl: '', opacity: 1, clipPolygon: f.rect(5, 5, 30, 30).vertices,
    }, { width: 40, height: 40, rgba });
    expect(result.contourCount).toBe(1);
    const subject = result.createdEntities[0];
    expect(subject.type).toBe('polyline');
    if (subject.type === 'polyline') {
      expect(subject.vertices.every(p => p.x >= 14 && p.x <= 26 && p.y >= 14 && p.y <= 26)).toBe(true);
    }
  });

  it('fits a full-sheet view above the title without changing fixed scale', () => {
    const f = fixture();
    const vp = { id: 'a', x: 10, y: 10, width: 400, height: 277, camera: f.doc.camera, scale: 0, locked: false, frozenLayers: [] };
    const fit = fitPlotViewport(f.doc.layouts[0], vp);
    expect(fit.y).toBeGreaterThan(32);
    expect(fit.y + fit.height).toBe(287);
    expect(fitPlotViewport(f.doc.layouts[0], { ...vp, scale: 2 }).y).toBe(10);
  });

  it('sizes missing DXF annotations from model extents and respects explicit values', () => {
    const drawing = (size: number, header = '') => parseDxf('0\nSECTION\n2\nHEADER\n' + header +
      '0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0\n20\n0\n11\n' + size + '\n21\n0\n0\nENDSEC\n0\nEOF\n');
    expect(drawing(12000).settings.textHeight).toBe(200);
    expect(drawing(240).dimStyle.textHeight).toBe(4);
    expect(drawing(240, '9\n$TEXTSIZE\n40\n7\n').settings.textHeight).toBe(7);
  });
});
