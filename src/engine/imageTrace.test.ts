import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type ImageEntity } from '@core/index';
import { traceImageUnderlayEntity, type ImageTraceOptions } from '@export/v4Export';
import { calibrateEntitiesBy2Points, serializeProject, deserializeProject } from '@export/index';
import { startCommand } from './commandRunner';

function sketch() {
  const width = 300, height = 220;
  const doc = createBlankDocument();
  const image: ImageEntity = { ...makeBaseProps(doc), type: 'image', name: 'plate', position: { x: 0, y: 0 },
    rotation: 0, width, height, opacity: 1, dataUrl: '' };
  doc.entities.push(image);
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  const draw = (ink: (x: number, y: number) => boolean) => {
    for (let i = 0; i < width * height; i++) if (ink(i % width, Math.floor(i / width))) rgba.fill(0, i * 4, i * 4 + 3);
  };
  const trace = (opts: ImageTraceOptions = {}) => traceImageUnderlayEntity(doc, image, { width, height, rgba }, opts);
  return { draw, trace, doc, image };
}

describe('Raster strokes', () => {
  it('opens the same preview with or without a selected image', () => {
    const { doc, image } = sketch();
    for (const ids of [[], [image.id]]) {
      const result = startCommand('IMAGETRACE', doc, new Set(ids));
      expect(result.dialogTab).toBe('trace');
      expect(result.docPatch).toBeUndefined();
    }
  });
  it('creates one rectangle per outline and real bores, with optional text filtering', () => {
    const { draw, trace } = sketch();
    draw((x, y) => Math.abs(Math.max(Math.abs(x - 150) - 130, Math.abs(y - 90) - 80)) <= 2
      || Math.abs(Math.max(Math.abs(x - 150) - 20, Math.abs(y - 90) - 30)) <= 1
      || Math.abs(Math.hypot(Math.abs(x - 150) - 75, y - 90) - 18) < 2
      || (x >= 30 && x < 90 && y >= 190 && y < 202 && (x % 10 <= 1 || (x % 10 < 7 && y < 192))));
    const result = trace({ mode: 'sketch' }).createdEntities;
    expect(result.map(e => e.type).sort()).toEqual(['circle', 'circle', 'polyline', 'polyline']);
    for (const e of result) {
      if (e.type === 'polyline') expect([e.closed, e.vertices.length]).toEqual([true, 4]);
      if (e.type === 'circle') expect(Math.abs(e.radius - 18)).toBeLessThan(0.6);
    }
    expect(trace({ mode: 'sketch', filterText: false }).createdEntities.length).toBeGreaterThan(4);
  });
  it('keeps free lines, small isolated holes and a semicircle', () => {
    const { draw, trace } = sketch();
    draw((x, y) => (x >= 10 && x <= 100 && Math.abs(y - 30) <= 1)
      || Math.abs(Math.hypot(x - 50, y - 70) - 5) < 1
      || (x >= 150 && Math.abs(Math.hypot(x - 150, y - 100) - 60) < 2));
    expect(trace({ mode: 'sketch' }).createdEntities.map(e => e.type).sort()).toEqual(['arc', 'circle', 'line']);
  });
  it('scales just the traced geometry, including after saving and reopening', () => {
    const { draw, trace, image } = sketch();
    draw((x, y) => Math.abs(Math.max(Math.abs(x - 150) - 120, Math.abs(y - 100) - 80)) < 2
      || Math.abs(Math.hypot(x - 90, y - 100) - 20) < 1.5);
    const result = trace({ mode: 'sketch' });
    const frame = result.createdEntities.find(e => e.type === 'polyline')!;
    const scaled = calibrateEntitiesBy2Points(result.doc, result.createdIds, frame.vertices[0], frame.vertices[1], 540);
    const saved = deserializeProject(serializeProject(scaled.doc));
    const box = saved.entities.find(e => e.type === 'polyline')!;
    expect(box.vertices[1].x - box.vertices[0].x).toBeCloseTo(540);
    expect(box.vertices[2].y - box.vertices[0].y).toBeCloseTo(360);
    expect(saved.entities.find(e => e.type === 'circle')!.radius).toBeCloseTo(45, 0);
    expect(saved.entities.find(e => e.type === 'image')!.width).toBe(image.width);
  });
  it('clips an open stroke without creating a border and respects rotation', () => {
    const { draw, trace, image } = sketch();
    draw((x, y) => x > 10 && x < 280 && y === 120);
    image.rotation = Math.PI / 2;
    image.clipPolygon = [{ x: -110, y: 30 }, { x: -90, y: 30 }, { x: -90, y: 130 }, { x: -110, y: 130 }];
    const lines = trace({ mode: 'sketch' }).createdEntities;
    expect(lines).toHaveLength(1);
    expect(lines[0].type).toBe('line');
    if (lines[0].type === 'line') expect(Math.abs(lines[0].p2.y - lines[0].p1.y)).toBeCloseTo(100);
  });
  it('defaults to the inner and outer outline of a solid logo with a hole', () => {
    const { draw, trace } = sketch();
    draw((x, y) => Math.max(Math.abs(x - 140), Math.abs(y - 110)) < 90 && Math.hypot(x - 140, y - 110) > 40);
    expect(trace().createdEntities.map(e => e.type)).toEqual(['polyline', 'polyline']);
  });
});
