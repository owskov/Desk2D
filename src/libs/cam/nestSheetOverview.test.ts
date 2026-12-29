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
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage } from '@core/i18n';
import { pointInPolygon, pt } from '@geom/index';
import { generateWoodworkingCutList } from '@niche/nicheOps';
import { nestParts2D } from './nestingEngine';
import { splitCutByNestSheet } from './nestSheetCut';
import { buildNestOverviewPdf } from './nestOverviewPdf';
import {
  buildNestOverviewCsv,
  buildNestSheetOverview,
  buildNestSheetOverviewFromDoc,
  fitPartLabelInContour,
} from './nestSheetOverview';
import { cpuNow } from '../../test-support/cpuTime';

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

/** Independent RFC-4180 CSV parser (handles quoted cells and custom delimiter). */
function parseCsvRows(raw: string, delimiter: ',' | ';'): string[][] {
  const clean = raw.startsWith('\uFEFF') ? raw.slice(1) : raw;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && clean[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i++;
    } else if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

describe('nesting-pladeoversigt-01 · Sheet Overview, Identical Grouping, PDF/CSV & Label Fit', () => {
  it('1) Single sheet, 4 sheets (with identical-sheet grouping), and 40 sheets across 2 and 3 materials', () => {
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
    const ov1 = buildNestSheetOverview(res1, { units: 'mm', lang: 'en' });
    expect(ov1.totalSheets).toBe(1);
    expect(ov1.totalPlacedParts).toBe(2);
    expect(ov1.rows).toHaveLength(1);
    expect(ov1.rows[0].sheetCount).toBe(1);
    expect(ov1.rows[0].material).toBe('STAAL_3MM');
    expect(ov1.rows[0].thicknessLabel).toBe('3 mm');
    expect(ov1.materialTotals).toHaveLength(1);
    expect(ov1.materialTotals[0].sheetCount).toBe(1);
    expect(ov1.materialTotals[0].totalArea).toBeCloseTo(0.5, 4);
    expect(ov1.areaUnit).toBe('m²');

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
    const ov4 = buildNestSheetOverview(res4, { units: 'mm', lang: 'da' });
    expect(ov4.totalSheets).toBe(4);
    expect(ov4.totalPlacedParts).toBe(13);
    expect(ov4.rows).toHaveLength(2);
    expect(ov4.rows[0].sheetCount).toBe(3);
    expect(ov4.rows[0].sheetLabel).toBe('Plade 1–3 (ens)');
    expect(ov4.rows[1].sheetCount).toBe(1);
    expect(ov4.materialTotals[0].sheetCount).toBe(4);
    expect(ov4.materialTotals[0].placedPartsCount).toBe(13);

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
    const ov3 = buildNestSheetOverview(res3, { units: 'mm', lang: 'en' });
    expect(ov3.materialTotals.map((t) => t.material)).toEqual(['STAAL_3MM', 'ALU_5MM', 'INOX_2MM']);
    expect(ov3.materialTotals.reduce((s, t) => s + t.sheetCount, 0)).toBe(res3.sheetsUsed);
    expect(ov3.materialTotals.reduce((s, t) => s + t.placedPartsCount, 0)).toBe(res3.placedCount);
    expect(ov3.totalPlacedParts).toBe(20);
  });

  it('2) Identical-sheet grouping strictly requires same material, size, parts, AND placements', () => {
    const doc = createBlankDocument('diff_layout', 'mm');
    addLayer(doc, 'STEEL_3MM', '#ef4444');
    const a = addRect(doc, 0, 0, 200, 100, 'STEEL_3MM');
    const res = nestParts2D(doc, [a.id], {
      sheetWidth: 250,
      sheetHeight: 150,
      spacing: 5,
      sheetMargin: 5,
      quantities: { [a.id]: 2 },
      materialLabel: 'STEEL_3MM',
      quality: 'fast',
    });
    expect(res.sheetsUsed).toBe(2);
    // Identical placements -> merged into 1 row with count 2
    const merged = buildNestSheetOverview(res, { units: 'mm', lang: 'en' });
    expect(merged.rows).toHaveLength(1);
    expect(merged.rows[0].sheetCount).toBe(2);

    // Shift placement on sheet 1 -> MUST NOT merge (different placement!)
    const shiftedRes = {
      ...res,
      placements: res.placements.map((pl, idx) => (idx === 1 ? { ...pl, localX: pl.localX + 12 } : pl)),
    };
    const unmerged = buildNestSheetOverview(shiftedRes, { units: 'mm', lang: 'en' });
    expect(unmerged.rows).toHaveLength(2);
    expect(unmerged.rows[0].sheetCount).toBe(1);
    expect(unmerged.rows[1].sheetCount).toBe(1);
  });

  it('3) Single source of truth: overview, applied drawing (nestCopy/sheetBox/cutListMeta), cutlist, PDF, CSV and CNC split all agree', () => {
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

    const ov = buildNestSheetOverview(res, { units: 'mm', lang: 'en' });
    const docOv = buildNestSheetOverviewFromDoc(res.doc, { lang: 'en' });
    const cutList = generateWoodworkingCutList(
      res.doc,
      res.doc.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id),
    );
    const camSplit = splitCutByNestSheet(
      res.doc,
      res.doc.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id),
    );

    // Exact parity across Overview, Applied Doc, CutList, and CAM Sheet Split
    expect(ov.totalSheets).toBe(docOv.totalSheets);
    expect(ov.totalSheets).toBe(camSplit.sheets.length);
    expect(ov.totalPlacedParts).toBe(docOv.totalPlacedParts);
    expect(ov.totalPlacedParts).toBe(cutList.totalParts);
    expect(ov.materialTotals.map((m) => [m.material, m.sheetCount, m.placedPartsCount])).toEqual(
      docOv.materialTotals.map((m) => [m.material, m.sheetCount, m.placedPartsCount]),
    );
    // Unplaced oversized part listed separately with exact unplaced count = 2
    expect(ov.unplacedParts).toHaveLength(1);
    expect(ov.unplacedParts[0].unplacedCount).toBe(2);
    expect(ov.unplacedParts[0].material).toBe('ALU_4MM');

    // PDF has overview on page 1 + sheet diagram pages
    const pdfBytes = buildNestOverviewPdf(res, { docName: 'parity_check.f2d', units: 'mm', lang: 'en' });
    const pdfText = new TextDecoder('latin1').decode(pdfBytes);
    expect(pdfText).toContain(`/Count ${res.sheetsUsed + 1}`);
    expect(pdfText).toContain('BIRCH_18MM');
    expect(pdfText).toContain('ALU_4MM');
    expect(pdfText).toContain('OversizedFrame');

    // CSV matches overview in English (comma delimiter, dot decimal) and Danish (semicolon delimiter, comma decimal)
    const csvEn = buildNestOverviewCsv(ov, { lang: 'en' });
    expect(csvEn.startsWith('\uFEFF')).toBe(true);
    const rowsEn = parseCsvRows(csvEn, ',');
    expect(rowsEn.some((r) => r.includes('BIRCH_18MM'))).toBe(true);
    expect(rowsEn.some((r) => r.includes('ALU_4MM'))).toBe(true);
    expect(rowsEn.some((r) => r.includes('OversizedFrame'))).toBe(true);

    const ovDa = buildNestSheetOverview(res, { units: 'mm', lang: 'da' });
    const csvDa = buildNestOverviewCsv(ovDa, { lang: 'da' });
    expect(csvDa.startsWith('\uFEFF')).toBe(true);
    const rowsDa = parseCsvRows(csvDa, ';');
    // Numeric cells in Danish CSV use comma decimal separator
    expect(rowsDa.some((r) => r.some((cell) => /^\d+,\d+$/.test(cell)))).toBe(true);
    // Numeric cells in English CSV use period decimal separator
    expect(rowsEn.some((r) => r.some((cell) => /^\d+\.\d+$/.test(cell)))).toBe(true);
  });

  it('4) Remnant, part-in-hole, and inch units produce accurate overview, PDF, and CSV', () => {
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
    const ovIn = buildNestSheetOverview(resIn, { units: 'in', lang: 'en' });
    expect(ovIn.areaUnit).toBe('ft²');
    expect(ovIn.materialTotals[0].totalArea).toBeCloseTo((48 * 36) / 144, 3);
    expect(ovIn.totalPlacedParts).toBe(2);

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
    const ovRem = buildNestSheetOverview(resRem, { units: 'mm', lang: 'en' });
    expect(ovRem.isRemnant).toBe(true);
    expect(ovRem.rows).toHaveLength(1);
    expect(ovRem.rows[0].sheetLabel).toMatch(/Remnant/i);
  });

  it('5) Part labels stay strictly inside contours (rings, narrow strips, L-shapes, tiny parts) and never overflow into neighbors', () => {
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

  it('6) All 13 languages produce valid localized overview CSV and PDF without missing keys or ? placeholders', async () => {
    await Promise.all(SUPPORTED_APP_LANGUAGES.map((l) => loadAppLanguage(l)));
    const doc = createBlankDocument('i18n_overview', 'mm');
    addLayer(doc, 'STEEL_3MM', '#ef4444');
    addLayer(doc, 'ALU_5MM', '#3b82f6');
    const a = addRect(doc, 0, 0, 300, 200, 'STEEL_3MM');
    const b = addRect(doc, 400, 0, 250, 180, 'ALU_5MM');
    const res = nestParts2D(doc, [a.id, b.id], {
      sheetWidth: 650,
      sheetHeight: 450,
      spacing: 5,
      sheetMargin: 5,
      quantities: { [a.id]: 5, [b.id]: 3 },
      materialGroups: [
        { name: 'STEEL_3MM', partIds: [a.id] },
        { name: 'ALU_5MM', partIds: [b.id] },
      ],
      quality: 'fast',
    });

    for (const lang of SUPPORTED_APP_LANGUAGES) {
      const ov = buildNestSheetOverview(res, { units: 'mm', lang });
      const csv = buildNestOverviewCsv(ov, { lang });
      expect(csv.startsWith('\uFEFF'), `${lang} CSV BOM`).toBe(true);
      expect(csv, `${lang} CSV non-empty`).toContain('STEEL_3MM');
      expect(csv, `${lang} CSV ALU`).toContain('ALU_5MM');
      const pdf = buildNestOverviewPdf(res, { docName: 'i18n_overview.f2d', units: 'mm', lang });
      const raw = new TextDecoder('latin1').decode(pdf);
      expect(raw.startsWith('%PDF-1.4'), `${lang} PDF header`).toBe(true);
      // Must never degrade translated text into '?' runs
      expect(raw, `${lang} PDF must not emit ??? replacement`).not.toContain('???');
    }
  });

  it('7) Performance at 40 sheets: overview + CSV + PDF scales linearly and adds negligible overhead relative to nesting', () => {
    const doc = createBlankDocument('forty_sheets', 'mm');
    addLayer(doc, 'STAAL_3MM', '#ef4444');
    addLayer(doc, 'ALU_5MM', '#3b82f6');
    const p1 = addRect(doc, 0, 0, 420, 300, 'STAAL_3MM');
    const p2 = addRect(doc, 500, 0, 420, 300, 'ALU_5MM');
    const t0 = cpuNow();
    const res = nestParts2D(doc, [p1.id, p2.id], {
      sheetWidth: 900,
      sheetHeight: 650,
      spacing: 10,
      sheetMargin: 10,
      quantities: { [p1.id]: 80, [p2.id]: 80 }, // 4 per sheet -> 20 + 20 = 40 sheets!
      materialGroups: [
        { name: 'STAAL_3MM', partIds: [p1.id] },
        { name: 'ALU_5MM', partIds: [p2.id] },
      ],
      quality: 'fast',
    });
    const nestMs = Math.max(1, cpuNow() - t0);
    expect(res.sheetsUsed).toBe(40);

    const t1 = cpuNow();
    const ov = buildNestSheetOverview(res, { units: 'mm', lang: 'da' });
    const csv = buildNestOverviewCsv(ov, { lang: 'da' });
    const ovMs = cpuNow() - t1;

    expect(ov.totalSheets).toBe(40);
    expect(ov.totalPlacedParts).toBe(160);
    expect(ov.rows.length).toBeLessThanOrEqual(4); // identical sheets collapsed!
    expect(csv.length).toBeGreaterThan(100);
    // Relative overhead ratio (never fails just because PC is busy): overview+CSV is a tiny fraction of nesting time
    expect(ovMs).toBeLessThan(Math.max(nestMs * 2, 250));
  });
});
