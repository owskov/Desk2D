import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createId,
  makeBaseProps,
  type CadDocument,
  type CircleEntity,
  type PolylineEntity,
  type TextEntity,
} from '@core/index';
import * as cam from './index';
import { parseDxf, writeDxf } from '@dxf/index';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { pointInPolygon, pt } from '@geom/index';
import { generateWoodworkingCutList } from '@niche/nicheOps';
import { nestParts2D } from './nestingEngine';
import { splitCutByNestSheet } from './nestSheetCut';
import { fitPartLabelInContour } from './nestSheetOverview';

function addRect(
  doc: CadDocument,
  x: number,
  y: number,
  w: number,
  h: number,
  layer = '0',
  cutListMeta?: PolylineEntity['cutListMeta'],
): PolylineEntity {
  const ent: PolylineEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'polyline',
    layer,
    closed: true,
    vertices: [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)],
    ...(cutListMeta ? { cutListMeta } : {}),
  };
  doc.entities.push(ent);
  return ent;
}

function addCircle(doc: CadDocument, cx: number, cy: number, r: number, layer = '0'): CircleEntity {
  const ent: CircleEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'circle',
    layer,
    center: pt(cx, cy),
    radius: r,
  };
  doc.entities.push(ent);
  return ent;
}

function addText(doc: CadDocument, x: number, y: number, text: string, layer = 'NOTES', height = 10): TextEntity {
  const ent: TextEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'text',
    layer,
    position: pt(x, y),
    text,
    height,
    rotation: 0,
    align: 'left',
  };
  doc.entities.push(ent);
  return ent;
}

function addLayer(doc: CadDocument, name: string, color = '#38bdf8') {
  if (!doc.layers.some((l) => l.name.toLowerCase() === name.toLowerCase())) {
    doc.layers.push({
      name,
      color,
      visible: true,
      frozen: false,
      locked: false,
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      printable: true,
    });
  }
}

describe('Nesting placement and labels', () => {
  it('places the requested copies on single and multiple sheets and separates material groups', () => {
    // --- 1 sheet ---
    const doc1 = createBlankDocument('single_sheet', 'mm');
    addLayer(doc1, 'STAAL_3MM', '#ef4444');
    const r1 = addRect(doc1, 0, 0, 200, 120, 'STAAL_3MM');
    addText(doc1, 20, 40, 'BR-01', 'NOTES');
    const res1 = nestParts2D(doc1, [r1.id], {
      sheetWidth: 1000,
      sheetHeight: 500,
      spacing: 5,
      sheetMargin: 5,
      quantities: { [r1.id]: 2 },
      materialLabel: 'STAAL_3MM',
      quality: 'fast',
    });
    expect(res1.sheetsUsed).toBe(1);
    expect(res1.placedCount).toBe(2);

    // --- 4 sheets with 3 identical + 1 remainder sheet ---
    const doc4 = createBlankDocument('four_sheets', 'mm');
    addLayer(doc4, 'STAAL_3MM', '#ef4444');
    const p4 = addRect(doc4, 0, 0, 400, 300, 'STAAL_3MM');
    addText(doc4, 40, 100, 'PL-01', 'NOTES');
    const res4 = nestParts2D(doc4, [p4.id], {
      sheetWidth: 900,
      sheetHeight: 700,
      spacing: 10,
      sheetMargin: 10,
      quantities: { [p4.id]: 13 }, // 4 per sheet -> 3 identical sheets (4 each) + 1 sheet with 1 part = 4 sheets
      materialLabel: 'STAAL_3MM',
      quality: 'fast',
    });
    expect(res4.sheetsUsed).toBe(4);
    expect(res4.placedCount).toBe(13);

    // --- 3 materials (two + three materials) ---
    const doc3 = createBlankDocument('three_materials', 'mm');
    addLayer(doc3, 'STAAL_3MM', '#ef4444');
    addLayer(doc3, 'ALU_5MM', '#3b82f6');
    addLayer(doc3, 'INOX_2MM', '#10b981');
    const m1 = addRect(doc3, 0, 0, 300, 200, 'STAAL_3MM');
    const m2 = addRect(doc3, 400, 0, 260, 180, 'ALU_5MM');
    const m3 = addRect(doc3, 800, 0, 220, 160, 'INOX_2MM');
    const res3 = nestParts2D(doc3, [m1.id, m2.id, m3.id], {
      sheetWidth: 650,
      sheetHeight: 450,
      spacing: 5,
      sheetMargin: 5,
      quantities: { [m1.id]: 9, [m2.id]: 5, [m3.id]: 6 },
      materialGroups: [
        { name: 'STAAL_3MM', partIds: [m1.id] },
        { name: 'ALU_5MM', partIds: [m2.id] },
        { name: 'INOX_2MM', partIds: [m3.id] },
      ],
      quality: 'fast',
    });
    expect([...new Set(res3.sheets.map(s => s.material))]).toEqual(['STAAL_3MM', 'ALU_5MM', 'INOX_2MM']);
    expect(res3.placedCount).toBe(20);
  });

  it.each([false, true])('preserves both stock records on CUT and exports both outlines (swap materials: %s)', (swap) => {
    const doc = createBlankDocument('two-materials', 'mm');
    addLayer(doc, 'CUT');
    const discs = [addCircle(doc, 0, 0, 40, 'CUT'), addCircle(doc, 200, 0, 50, 'CUT')];
    const stock = [{ material: 'STEEL', thickness: 3 }, { material: 'ALU', thickness: 5 }];
    if (swap) stock.reverse();
    discs.forEach((disc, i) => { disc.cutListMeta = { ...stock[i], partName: 'Disc' + i }; });
    const ids = discs.map(disc => disc.id);
    const { parts } = cam.extractNestableParts(doc, ids, {});
    const { groups } = cam.detectNestMaterialGroups(parts, 'mm');
    expect(groups).toHaveLength(2);
    for (const materialGroups of [groups, undefined]) {
      const result = nestParts2D(doc, ids, {
        sheetWidth: 250, sheetHeight: 250, spacing: 5, sheetMargin: 5, materialGroups, origin: pt(500, 0),
      });
      expect(result.sheetsUsed).toBe(materialGroups ? 2 : 1);
      expect(result.placedCount).toBe(2);
      const reopened = deserializeProject(serializeProject(result.doc));
      const copies = reopened.entities.filter(e => e.type === 'circle' && e.nestCopy?.role === 'part');
      expect(copies).toHaveLength(2);
      discs.forEach((disc, i) => {
        const copy = copies.find(e => e.type === 'circle' && e.radius === disc.radius);
        expect(copy?.cutListMeta).toMatchObject(stock[i]);
      });
      const radii = result.sheets.flatMap(sheet => {
        const file = cam.buildSheetLocalExportDocument(doc, result, sheet.sheetIndex)!;
        return parseDxf(writeDxf(file.exportDoc)).entities.flatMap(e => e.type === 'circle' ? [e.radius] : []);
      });
      expect(radii.sort((a, b) => a - b)).toEqual([40, 50]);
    }
  });

  it('does not expose sheet reports or their exporters in the CAM API', () => {
    for (const key of ['buildNestSheetOverview', 'buildNestSheetOverviewFromDoc', 'buildNestOverviewCsv', 'buildNestOverviewPdf']) {
      expect(cam).not.toHaveProperty(key);
    }
  });

  it('agrees with the applied cut list and CAM split and flags the oversized part', () => {
    const doc = createBlankDocument('parity_check', 'mm');
    addLayer(doc, 'BIRCH_18MM', '#d97706');
    addLayer(doc, 'ALU_4MM', '#3b82f6');
    const p1 = addRect(doc, 0, 0, 300, 200, 'BIRCH_18MM', { partName: 'SidePanel', material: 'BIRCH_18MM', thickness: 18 });
    const p2 = addRect(doc, 400, 0, 240, 150, 'ALU_4MM', { partName: 'Bracket', material: 'ALU_4MM', thickness: 4 });
    // Add an oversized part that will not fit on the sheet
    const big = addRect(doc, 800, 0, 900, 600, 'ALU_4MM', { partName: 'OversizedFrame', material: 'ALU_4MM', thickness: 4 });

    const res = nestParts2D(doc, [p1.id, p2.id, big.id], {
      sheetWidth: 650,
      sheetHeight: 450,
      spacing: 5,
      sheetMargin: 5,
      quantities: { [p1.id]: 6, [p2.id]: 5, [big.id]: 2 },
      materialGroups: [
        { name: 'BIRCH_18MM', partIds: [p1.id] },
        { name: 'ALU_4MM', partIds: [p2.id, big.id] },
      ],
      quality: 'fast',
    });

    const cutList = generateWoodworkingCutList(
      res.doc,
      res.doc.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id),
    );
    const camSplit = splitCutByNestSheet(
      res.doc,
      res.doc.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id),
    );

    expect(res.sheetsUsed).toBe(camSplit.sheets.length);
    expect(res.placedCount).toBe(cutList.totalParts);
    expect(res.placedCount).toBe(11);
    expect(res.unplacedReasons[big.id]).toBeTruthy();
  });

  it('places parts in holes in inch units and on a remnant', () => {
    // Part-in-hole in inches
    const docIn = createBlankDocument('inch_hole', 'in');
    addLayer(docIn, 'PLYWOOD_0.75IN', '#d97706');
    const outer = addRect(docIn, 0, 0, 24, 24, 'PLYWOOD_0.75IN');
    addRect(docIn, 4, 4, 16, 16, 'PLYWOOD_0.75IN'); // hole inside outer
    const small = addRect(docIn, 30, 0, 10, 10, 'PLYWOOD_0.75IN');
    const resIn = nestParts2D(docIn, docIn.entities.map((e) => e.id), {
      sheetWidth: 48,
      sheetHeight: 36,
      spacing: 0.25,
      sheetMargin: 0.25,
      allowPartInHole: true,
      groupHoles: true,
      materialLabel: 'PLYWOOD_0.75IN',
      quality: 'fast',
    });
    expect(resIn.placements.some((p) => p.nestedInHole)).toBe(true);
    expect(resIn.placedCount).toBe(2);

    // Remnant nesting
    const docRem = createBlankDocument('remnant_ov', 'mm');
    const part = addRect(docRem, 0, 0, 120, 80, '0');
    const resRem = nestParts2D(docRem, [part.id], {
      sheetWidth: 500,
      sheetHeight: 400,
      spacing: 5,
      sheetMargin: 5,
      sheetContour: {
        outer: [pt(0, 0), pt(500, 0), pt(500, 300), pt(250, 300), pt(250, 400), pt(0, 400)],
        holes: [],
      },
      quality: 'fast',
    });
    expect(resRem.remnant).toBeDefined();
    expect(resRem.sheetsUsed).toBe(1);
  });

  it('keeps part labels inside rings, narrow strips, L-shapes and tiny parts', () => {
    // Narrow strip 120 × 12 mm with long name -> shrinks or uses #N, box stays strictly inside contour
    const strip = [pt(0, 0), pt(120, 0), pt(120, 12), pt(0, 12)];
    const fitStrip = fitPartLabelInContour(strip, [], {
      candidates: ['VeryLongPartName-12345 · 90°', 'VeryLongPartName-12345', '#1'],
      maxFontSize: 18,
      minFontSize: 4,
    });
    if (fitStrip) {
      const halfW = fitStrip.boxWidth / 2;
      const halfH = fitStrip.boxHeight / 2;
      const corners = [
        pt(fitStrip.x - halfW, fitStrip.y - halfH),
        pt(fitStrip.x + halfW, fitStrip.y - halfH),
        pt(fitStrip.x + halfW, fitStrip.y + halfH),
        pt(fitStrip.x - halfW, fitStrip.y + halfH),
      ];
      for (const c of corners) {
        expect(pointInPolygon(c, strip)).toBe(true);
      }
    }

    // Thin ring (outer R=50, inner R=45 -> wall thickness only 5 mm) -> must NOT place text over the hole or outside
    const ringOuter: { x: number; y: number }[] = [];
    const ringHole: { x: number; y: number }[] = [];
    for (let i = 0; i < 32; i++) {
      const a = (2 * Math.PI * i) / 32;
      ringOuter.push(pt(50 + 50 * Math.cos(a), 50 + 50 * Math.sin(a)));
      ringHole.push(pt(50 + 45 * Math.cos(a), 50 + 45 * Math.sin(a)));
    }
    const fitRing = fitPartLabelInContour(ringOuter, [ringHole], {
      candidates: ['FLANGE-RING-01', '#7'],
      maxFontSize: 14,
      minFontSize: 6,
    });
    // Wall is only 5 mm thick while minFontSize is 6 -> must be omitted (null)!
    expect(fitRing).toBeNull();

    // Concave L-shape -> fitted label box must lie 100% inside L-shape (never in notch where neighbor can sit)
    const lShape = [pt(0, 0), pt(100, 0), pt(100, 28), pt(28, 28), pt(28, 100), pt(0, 100)];
    const fitL = fitPartLabelInContour(lShape, [], {
      candidates: ['BRACKET-L01', '#3'],
      maxFontSize: 14,
      minFontSize: 4,
    });
    expect(fitL).not.toBeNull();
    const hw = fitL!.boxWidth / 2;
    const hh = fitL!.boxHeight / 2;
    for (const c of [
      pt(fitL!.x - hw, fitL!.y - hh),
      pt(fitL!.x + hw, fitL!.y - hh),
      pt(fitL!.x + hw, fitL!.y + hh),
      pt(fitL!.x - hw, fitL!.y + hh),
    ]) {
      expect(pointInPolygon(c, lShape)).toBe(true);
    }
  });
});
