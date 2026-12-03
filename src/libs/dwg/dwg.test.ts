import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createFloorPlanSample,
  createMechanicalFlangeSample,
  makeBaseProps,
} from '@core/index';
import { convertDwgToDxf, detectDwgVersion, parseDwg, writeDwg } from './index';

describe('@free2dcad/dwg — Native Binary AutoCAD .DWG Reader (GNU LibreDWG WASM) & Writer', () => {
  it('writes valid binary AC1004 DWG and decodes it losslessly via GNU LibreDWG WASM', async () => {
    const doc = createBlankDocument('DwgRoundTripTest', 'mm');
    doc.layers.push(
      { name: 'WALLS', color: '#ef4444', linetype: 'CONTINUOUS', lineweight: 0.35, visible: true, frozen: false, locked: false, printable: true },
      { name: 'DIMS', color: '#22c55e', linetype: 'CONTINUOUS', lineweight: 0.18, visible: true, frozen: false, locked: false, printable: true },
    );

    const baseWall = { ...makeBaseProps(doc), layer: 'WALLS' };
    const baseDim = { ...makeBaseProps(doc), layer: 'DIMS' };

    doc.entities.push(
      { ...baseWall, id: 'e-line', type: 'line', p1: { x: 10, y: 20 }, p2: { x: 210, y: 20 } },
      { ...baseWall, id: 'e-circle', type: 'circle', center: { x: 100, y: 120 }, radius: 45 },
      {
        ...baseWall,
        id: 'e-arc',
        type: 'arc',
        center: { x: 200, y: 120 },
        radius: 30,
        startAngle: 0,
        endAngle: Math.PI / 2,
        clockwise: false,
      },
      { ...baseDim, id: 'e-pt', type: 'point', position: { x: 55, y: 65 } },
      {
        ...baseWall,
        id: 'e-pl',
        type: 'polyline',
        closed: true,
        vertices: [
          { x: 0, y: 0, bulge: 0 },
          { x: 100, y: 0, bulge: 0.5 },
          { x: 100, y: 80, bulge: 0 },
          { x: 0, y: 80, bulge: 0 },
        ],
      },
      {
        ...baseDim,
        id: 'e-txt',
        type: 'text',
        position: { x: 25, y: 95 },
        text: 'HALLWAY 2D',
        height: 12,
        rotation: Math.PI / 6,
        align: 'left',
      },
      {
        ...baseWall,
        id: 'e-mline',
        type: 'mline',
        points: [
          { x: 0, y: 200 },
          { x: 150, y: 200 },
          { x: 150, y: 300 },
        ],
        width: 20,
        justification: 'zero',
        closed: false,
        caps: true,
      },
      {
        ...baseDim,
        id: 'e-table',
        type: 'table',
        position: { x: 300, y: 200 },
        rows: 2,
        cols: 2,
        colWidths: [60, 60],
        rowHeights: [20, 20],
        cells: [
          ['ITEM', 'QTY'],
          ['BOLT', '4'],
        ],
        textHeight: 8,
        title: 'PARTS',
      },
    );

    const dwgBytes = writeDwg(doc);
    expect(dwgBytes).toBeInstanceOf(Uint8Array);
    expect(dwgBytes.length).toBeGreaterThan(1200);
    expect(detectDwgVersion(dwgBytes)).toBe('AC1004');

    // Decode live through GNU LibreDWG WASM
    const parsed = await parseDwg(dwgBytes, 'DwgRoundTripTest.dwg');
    expect(parsed.version).toBe('AC1004');
    expect(parsed.doc.name).toBe('DwgRoundTripTest');
    expect(parsed.doc.layers.some((l) => l.name === 'WALLS')).toBe(true);
    expect(parsed.doc.layers.some((l) => l.name === 'DIMS')).toBe(true);

    // Verify exact entity round-trip
    const line = parsed.doc.entities.find(
      (e) => e.type === 'line' && e.layer === 'WALLS' && Math.abs(e.p1.x - 10) < 0.01 && Math.abs(e.p2.x - 210) < 0.01,
    );
    expect(line).toBeDefined();

    const circle = parsed.doc.entities.find((e) => e.type === 'circle' && Math.abs(e.radius - 45) < 0.01);
    expect(circle).toBeDefined();
    if (circle?.type === 'circle') {
      expect(circle.center.x).toBeCloseTo(100, 3);
      expect(circle.center.y).toBeCloseTo(120, 3);
      expect(circle.layer).toBe('WALLS');
    }

    const arc = parsed.doc.entities.find((e) => e.type === 'arc' && Math.abs(e.radius - 30) < 0.01);
    expect(arc).toBeDefined();

    const point = parsed.doc.entities.find(
      (e) => e.type === 'point' && Math.abs(e.position.x - 55) < 0.01 && Math.abs(e.position.y - 65) < 0.01,
    );
    expect(point).toBeDefined();

    const pl = parsed.doc.entities.find((e) => e.type === 'polyline' && e.closed && e.vertices.length === 4);
    expect(pl).toBeDefined();
    if (pl?.type === 'polyline') {
      expect(pl.vertices[1].bulge ?? 0).toBeCloseTo(0.5, 4);
    }

    const txt = parsed.doc.entities.find((e) => e.type === 'text' && e.text === 'HALLWAY 2D');
    expect(txt).toBeDefined();
    if (txt?.type === 'text') {
      expect(txt.height).toBeCloseTo(12, 3);
      expect(txt.rotation).toBeCloseTo(Math.PI / 6, 3);
      expect(txt.layer).toBe('DIMS');
    }

    // Table texts and MLINE boundary lines should also be decoded cleanly
    expect(parsed.doc.entities.some((e) => e.type === 'text' && e.text === 'BOLT')).toBe(true);
    expect(parsed.doc.entities.length).toBeGreaterThan(15);

    // Direct DWG -> DXF conversion via LibreDWG WASM
    const dxfStr = await convertDwgToDxf(dwgBytes);
    expect(dxfStr).toContain('ENTITIES');
    expect(dxfStr).toContain('HALLWAY 2D');
  }, 20000);

  it('round-trips full architectural FloorPlan and mechanical Flange drawings through binary DWG', async () => {
    const floorPlan = createFloorPlanSample();
    const fpBytes = writeDwg(floorPlan);
    const fpBack = await parseDwg(fpBytes, 'FloorPlan.dwg');
    expect(fpBack.version).toBe('AC1004');
    expect(fpBack.doc.entities.length).toBeGreaterThan(40);
    expect(fpBack.doc.layers.some((l) => l.name === 'A-WALL')).toBe(true);

    const flange = createMechanicalFlangeSample();
    const flBytes = writeDwg(flange);
    const flBack = await parseDwg(flBytes, 'Flange.dwg');
    expect(flBack.version).toBe('AC1004');
    expect(flBack.doc.entities.filter((e) => e.type === 'circle').length).toBeGreaterThanOrEqual(8);
    expect(flBack.doc.layers.some((l) => l.name === 'CENTER')).toBe(true);
    // Verify AutoCAD %%c escape codes decode back to Ø cleanly
    const texts = flBack.doc.entities.filter((e) => e.type === 'text').map((e) => e.text);
    expect(texts.some((t) => t.includes('Ø'))).toBe(true);
    expect(texts.some((t) => t.includes('%%c'))).toBe(false);
  }, 20000);

  it('rejects invalid / non-DWG binary input cleanly', async () => {
    const garbage = new TextEncoder().encode('NOT_A_REAL_DWG_BINARY_FILE');
    expect(detectDwgVersion(garbage)).toBe('NOT_A_');
    await expect(parseDwg(garbage, 'broken.dwg')).rejects.toThrow(/Failed to decode DWG/i);
  });
});
