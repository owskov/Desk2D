import { describe, expect, it } from 'vitest';
import {
  alignEntities2Point,
  breakEntityAtPoints,
  chamferTwoLines,
  createBlankDocument,
  createCenterLineBetweenLines,
  createCenterMark,
  createFloorPlanSample,
  createMechanicalFlangeSample,
  createPathArray,
  createPolarArray,
  createRectangularArray,
  divideOrMeasureEntity,
  explodeEntity,
  extendEntityAtPoint,
  filletPolylineEntity,
  filletTwoLines,
  findAndReplaceText,
  joinEntities,
  lengthenEntity,
  makeBaseProps,
  overkillDocument,
  parseCadInput,
  purgeDocument,
  resolveCommandName,
  resolveSnap,
  stretchEntity,
  trimEntityAtPoint,
  ucsToWorld,
  worldToUcs,
} from './index';
import { parseDxf, writeDxf } from '@dxf/index';
import { deserializeProject, exportDocumentToPdf, exportDocumentToSvg, serializeProject } from '@export/index';

describe('@free2dcad/core + dxf + export — Full CAD Pipeline', () => {
  it('parses AutoCAD absolute, relative, polar & expression inputs', () => {
    const abs = parseCadInput('100, 50');
    expect(abs).toEqual({ kind: 'point', point: { x: 100, y: 50 } });

    const rel = parseCadInput('@25,-10', { x: 100, y: 50 });
    expect(rel).toEqual({ kind: 'point', point: { x: 125, y: 40 } });

    const pol = parseCadInput('@100<90', { x: 10, y: 20 });
    expect(pol.kind).toBe('point');
    if (pol.kind === 'point') {
      expect(pol.point.x).toBeCloseTo(10, 5);
      expect(pol.point.y).toBeCloseTo(120, 5);
    }

    const expr = parseCadInput('25.4 * 2');
    expect(expr).toEqual({ kind: 'number', value: 50.8 });

    // Parenthesized arithmetic expressions (QuickCalc & CLI)
    expect(parseCadInput('(8+4)*3')).toEqual({ kind: 'number', value: 36 });
    expect(parseCadInput('((10+2)*(5-1))/4')).toEqual({ kind: 'number', value: 12 });
    expect(parseCadInput('-(8+4)')).toEqual({ kind: 'number', value: -12 });
  });

  it('resolves all core AutoCAD aliases', () => {
    expect(resolveCommandName('l')).toBe('LINE');
    expect(resolveCommandName('pl')).toBe('PLINE');
    expect(resolveCommandName('tr')).toBe('TRIM');
    expect(resolveCommandName('ex')).toBe('EXTEND');
    expect(resolveCommandName('f')).toBe('FILLET');
    expect(resolveCommandName('cha')).toBe('CHAMFER');
    expect(resolveCommandName('o')).toBe('OFFSET');
    expect(resolveCommandName('dli')).toBe('DIMLINEAR');
    expect(resolveCommandName('mi')).toBe('MIRROR');
    expect(resolveCommandName('x')).toBe('EXPLODE');
    expect(resolveCommandName('j')).toBe('JOIN');
  });

  it.each([0.5, 1, 8])('keeps the cursor local across concentric circles at zoom %s', (zoom) => {
    const doc = createBlankDocument();
    const center = { x: 0, y: 0 };
    for (const radius of [80, 90, 100]) {
      doc.entities.push({ ...makeBaseProps(doc), type: 'circle', center, radius });
    }
    for (const radius of [80, 90, 100]) {
      for (const px of [-11, -2, 0, 3, 10]) {
        const r = radius + px / zoom;
        const cursor = { x: 0.6 * r, y: 0.8 * r };
        expect(resolveSnap(cursor, doc, zoom).point).toEqual(cursor);
      }
    }
    expect(resolveSnap({ x: 3 / zoom, y: 4 / zoom }, doc, zoom).point).toEqual(center);
  });

  it('distinguishes a small hole from its center within a single snap aperture', () => {
    const doc = createBlankDocument();
    const center = { x: 0, y: 0 };
    doc.entities.push({ ...makeBaseProps(doc), type: 'circle', center, radius: 10 });
    const modes = doc.settings.osnapModes;
    expect(resolveSnap({ x: 1, y: 2 }, doc, 1).kind).toBe('center');
    expect(resolveSnap({ x: 10, y: 0 }, doc, 1).kind).toBe('quadrant');
    modes.quadrant = false;
    modes.nearest = true;
    const rim = resolveSnap({ x: 6, y: 8 }, doc, 1);
    expect(rim.kind).toBe('nearest');
    expect(rim.point.x).toBeCloseTo(6);
    expect(rim.point.y).toBeCloseTo(8);
    modes.center = false;
    expect(resolveSnap(center, doc, 1).kind).not.toBe('center');
  });

  it.each(['circle', 'donut', 'arc'] as const)('reserves remote %s centers for deliberate Center picks', (type) => {
    const doc = createBlankDocument();
    const center = { x: 0, y: 0 };
    const base = { ...makeBaseProps(doc), center };
    doc.entities.push(type === 'donut'
      ? { ...base, type, outerRadius: 100, innerRadius: 50 }
      : { ...base, type, radius: 100, startAngle: 0, endAngle: Math.PI * 1.5 });
    Object.assign(doc.settings.osnapModes, { quadrant: true, center: true, nearest: true, perpendicular: true, tangent: true });
    const snap = (x: number, y: number, from?: typeof center) => resolveSnap({ x, y }, doc, 1, from).kind;
    expect(snap(0, 100)).toBe('quadrant');
    expect(snap(9, 100)).toBe('quadrant');
    expect(snap(0, 0)).toBe('center');
    expect(snap(60, 80)).toBe('nearest');
    expect(snap(60, 80, { x: 120, y: 160 })).toBe('perpendicular');
    expect(snap(60, 80, { x: 140, y: 20 })).toBe('tangent');
    if (type === 'arc') {
      expect(snap(100, 0)).toBe('endpoint');
      expect(snap(-70, 71)).toBe('midpoint');
    }
    doc.entities.push({ ...makeBaseProps(doc), type: 'line', p1: { x: 60, y: 0 }, p2: { x: 60, y: 150 } });
    expect(snap(55, 84)).toBe('intersection');
    for (const key of Object.keys(doc.settings.osnapModes) as (keyof typeof doc.settings.osnapModes)[]) {
      doc.settings.osnapModes[key] = key === 'center';
    }
    expect(snap(60, 80)).toBe('center');
    expect(snap(0, 100)).toBe('center');
    expect(snap(0, 115)).toBeNull();
  });

  it('performs OSNAP endpoint, midpoint, center, and curve-curve intersection', () => {
    const doc = createBlankDocument();
    doc.entities.push(
      { id: 'l1', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 100, y: 100 } },
      { id: 'l2', type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 100 }, p2: { x: 100, y: 0 } },
    );
    const snapEnd = resolveSnap({ x: 2, y: 1 }, doc, 1);
    expect(snapEnd.kind).toBe('endpoint');
    expect(snapEnd.point).toEqual({ x: 0, y: 0 });

    const snapInt = resolveSnap({ x: 51, y: 49 }, doc, 1);
    expect(snapInt.point.x).toBeCloseTo(50, 4);
    expect(snapInt.point.y).toBeCloseTo(50, 4);
  });

  it('performs entity TRIM, EXTEND, FILLET, EXPLODE, JOIN, and ARRAY', () => {
    const doc = createBlankDocument();
    const l1 = { id: 'l1', type: 'line' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } };
    const l2 = { id: 'l2', type: 'line' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, p1: { x: 50, y: -50 }, p2: { x: 50, y: 50 } };
    doc.entities.push(l1, l2);

    const trimmed = trimEntityAtPoint(doc, l1, { x: 80, y: 0 });
    expect(trimmed).not.toBeNull();
    expect(trimmed!.addEntities).toHaveLength(1);
    expect((trimmed!.addEntities[0] as typeof l1).p2.x).toBeCloseTo(50, 5);

    const shortLine = { ...l1, id: 'l3', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } };
    doc.entities = [shortLine, l2];
    const extended = extendEntityAtPoint(doc, shortLine, { x: 19, y: 0 });
    expect(extended).not.toBeNull();
    expect((extended as typeof l1).p2.x).toBeCloseTo(50, 5);

    const fRes = filletTwoLines(
      { ...l1, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...l2, p1: { x: 100, y: 0 }, p2: { x: 100, y: 100 } },
      10,
      { x: 20, y: 0 },
      { x: 100, y: 80 },
    );
    expect(fRes?.arc?.radius).toBeCloseTo(10, 5);

    // Join the filleted pieces into one continuous polyline with arc bulge!
    const joined = joinEntities([fRes!.updated1, fRes!.arc!, fRes!.updated2]);
    expect(joined.joined).toHaveLength(1);
    expect(joined.consumedIds.size).toBe(3);

    // Explode back into 3 atomic entities!
    const exploded = explodeEntity(joined.joined[0], doc);
    expect(exploded).toHaveLength(3);

    // Rectangular & Polar Arrays
    expect(createRectangularArray([l1], 3, 4, 20, 30)).toHaveLength(11);
    expect(createPolarArray([l1], { x: 0, y: 0 }, 8, 360, true)).toHaveLength(7);
  });

  it('round-trips complex drawings through ASCII DXF, .f2d JSON, Vector SVG & Vector PDF 1.4', () => {
    const floorPlan = createFloorPlanSample();
    const flange = createMechanicalFlangeSample();

    // DXF Round-trip
    const dxfText = writeDxf(floorPlan);
    expect(dxfText).toContain('SECTION');
    expect(dxfText).toContain('ENTITIES');
    expect(dxfText).toContain('BLOCKS');
    expect(dxfText).toContain('EOF');

    const imported = parseDxf(dxfText, 'FloorPlan.dxf');
    expect(imported.entities.length).toBeGreaterThan(20);
    expect(Object.keys(imported.blocks)).toContain('DOOR-900');
    expect(imported.layers.some((l) => l.name === 'A-WALL')).toBe(true);

    // Native .f2d JSON Round-trip
    const json = serializeProject(flange);
    const restored = deserializeProject(json);
    expect(restored.entities.length).toBe(flange.entities.length);
    expect(restored.name).toBe(flange.name);

    // Vector SVG Export
    const svg = exportDocumentToSvg(flange, { theme: 'light' });
    expect(svg).toContain('<svg ');
    expect(svg).toContain('</svg>');
    expect(svg).toContain('layer-CENTER');

    // Pure TypeScript Vector PDF 1.4 Export
    const pdfBytes = exportDocumentToPdf(floorPlan, floorPlan.layouts[0]);
    const pdfHeader = new TextDecoder().decode(pdfBytes.slice(0, 12));
    const pdfTail = new TextDecoder().decode(pdfBytes.slice(-32));
    expect(pdfHeader.startsWith('%PDF-1.4')).toBe(true);
    expect(pdfTail).toContain('%%EOF');
    expect(pdfBytes.length).toBeGreaterThan(2000);
  });

  it('supports CHAMFER, BREAK, STRETCH, DIVIDE, MEASURE, ALIGN, and PURGE', () => {
    const l1 = { id: 'a', type: 'line' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } };
    const l2 = { id: 'b', type: 'line' as const, layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, p1: { x: 100, y: 0 }, p2: { x: 100, y: 100 } };

    const ch = chamferTwoLines(l1, l2, 10, 20, { x: 20, y: 0 }, { x: 100, y: 80 });
    expect(ch?.chamfer?.p1.x).toBeCloseTo(90, 5);
    expect(ch?.chamfer?.p2.y).toBeCloseTo(20, 5);

    const broken = breakEntityAtPoints(l1, { x: 30, y: 0 }, { x: 70, y: 0 });
    expect(broken).toHaveLength(2);

    const stretched = stretchEntity(l1, { minX: 80, minY: -10, maxX: 120, maxY: 10 }, { x: 25, y: 0 });
    expect(stretched.p1).toEqual({ x: 0, y: 0 });
    expect(stretched.p2).toEqual({ x: 125, y: 0 });

    expect(divideOrMeasureEntity(l1, 'divide', 4, '0')).toHaveLength(3);
    expect(divideOrMeasureEntity(l1, 'measure', 30, '0')).toHaveLength(3);

    const aligned = alignEntities2Point([l1], { x: 0, y: 0 }, { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 0, y: 200 }, true);
    expect((aligned[0] as typeof l1).p2.x).toBeCloseTo(0, 4);
    expect((aligned[0] as typeof l1).p2.y).toBeCloseTo(200, 4);

    const doc = createBlankDocument();
    const purged = purgeDocument(doc);
    expect(purged.removedLayers.length).toBeGreaterThan(0);
    expect(purged.doc.layers.some((l) => l.name === '0')).toBe(true);
  });

  it('supports v2.0 OVERKILL, LENGTHEN, FILLET Polyline, ARRAYPATH, CENTERMARK/LINE, FIND, UCS & new entity exports', () => {
    const doc = createBlankDocument();
    const base = makeBaseProps(doc);

    // OVERKILL: duplicate circle + overlapping collinear lines
    doc.entities.push(
      { ...base, id: 'l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 60, y: 0 } },
      { ...base, id: 'l2', type: 'line', p1: { x: 40, y: 0 }, p2: { x: 100, y: 0 } },
      { ...base, id: 'c1', type: 'circle', center: { x: 50, y: 50 }, radius: 20 },
      { ...base, id: 'c2', type: 'circle', center: { x: 50, y: 50 }, radius: 20 },
    );
    const ov = overkillDocument(doc);
    expect(ov.removedCount).toBe(1);
    expect(ov.mergedCount).toBe(1);
    expect(ov.doc.entities).toHaveLength(2);

    // LENGTHEN delta & total
    const line = ov.doc.entities[0];
    if (line.type === 'line') {
      const lDelta = lengthenEntity(line, 'delta', 25, { x: 95, y: 0 });
      expect(lDelta?.type === 'line' && lDelta.p2.x).toBeCloseTo(125, 4);
      const lTotal = lengthenEntity(line, 'total', 200, { x: 95, y: 0 });
      expect(lTotal?.type === 'line' && lTotal.p2.x).toBeCloseTo(200, 4);
    }

    // FILLET Polyline
    const pl = {
      ...base,
      id: 'pl1',
      type: 'polyline' as const,
      closed: true,
      vertices: [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 100 },
        { x: 0, y: 100 },
      ],
    };
    const fp = filletPolylineEntity(pl, 12);
    expect(fp.vertices.filter((v) => Math.abs(v.bulge ?? 0) > 0.1)).toHaveLength(4);

    // ARRAYPATH
    const dot = { ...base, id: 'd0', type: 'circle' as const, center: { x: 0, y: 0 }, radius: 3 };
    const pathLine = { ...base, id: 'p0', type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } };
    const pathCopies = createPathArray([dot], pathLine, doc, 'count', 5, true);
    expect(pathCopies).toHaveLength(4);

    // CENTERMARK & CENTERLINE
    const cm = createCenterMark({ ...base, id: 'cm-c', type: 'circle', center: { x: 10, y: 20 }, radius: 15 }, doc);
    expect(cm).toHaveLength(2);
    const cl = createCenterLineBetweenLines(
      { ...base, id: 'cl1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...base, id: 'cl2', type: 'line', p1: { x: 0, y: 40 }, p2: { x: 100, y: 40 } },
      doc,
    );
    expect(cl.p1.y).toBeCloseTo(20, 4);
    expect(cl.p2.y).toBeCloseTo(20, 4);

    // FIND & REPLACE across TEXT & TABLE
    const textDoc = createBlankDocument();
    textDoc.entities.push(
      { ...base, id: 't1', type: 'text', position: { x: 0, y: 0 }, text: 'OLD VALVE', height: 10, rotation: 0, align: 'left' },
      {
        ...base,
        id: 'tb1',
        type: 'table',
        position: { x: 0, y: 100 },
        rows: 1,
        cols: 2,
        colWidths: [50, 50],
        rowHeights: [20],
        cells: [['OLD', '1']],
        textHeight: 8,
        title: 'OLD BOM',
      },
      {
        ...base,
        id: 'ml1',
        type: 'mline',
        points: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
        width: 20,
        justification: 'zero',
        closed: false,
        caps: true,
      },
      {
        ...base,
        id: 'wi1',
        type: 'wipeout',
        points: [{ x: 10, y: 10 }, { x: 40, y: 10 }, { x: 40, y: 40 }, { x: 10, y: 40 }],
        showFrame: true,
      },
    );
    const found = findAndReplaceText(textDoc, 'OLD', 'NEW', false);
    expect(found.matchCount).toBe(3);

    // UCS coordinate transform round-trip
    const ucs = { origin: { x: 100, y: 50 }, rotation: Math.PI / 2 };
    const uPt = worldToUcs({ x: 100, y: 70 }, ucs);
    expect(uPt.x).toBeCloseTo(20, 5);
    expect(uPt.y).toBeCloseTo(0, 5);
    const wPt = ucsToWorld(uPt, ucs);
    expect(wPt.x).toBeCloseTo(100, 5);
    expect(wPt.y).toBeCloseTo(70, 5);

    // Export new entity types to DXF, SVG, PDF cleanly
    expect(writeDxf(found.doc)).toContain('NEW VALVE');
    expect(exportDocumentToSvg(found.doc)).toContain('NEW VALVE');
    expect(exportDocumentToPdf(found.doc, found.doc.layouts[0]).length).toBeGreaterThan(500);

    // Verify new aliases resolve cleanly
    expect(resolveCommandName('ml')).toBe('MLINE');
    expect(resolveCommandName('bo')).toBe('BOUNDARY');
    expect(resolveCommandName('wi')).toBe('WIPEOUT');
    expect(resolveCommandName('ov')).toBe('OVERKILL');
    expect(resolveCommandName('dar')).toBe('DIMARC');
    expect(resolveCommandName('dor')).toBe('DIMORDINATE');
    expect(resolveCommandName('be')).toBe('BEDIT');
    expect(resolveCommandName('dwgout')).toBe('DWGOUT');
  });
});
