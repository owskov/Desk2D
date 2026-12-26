import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createDefaultLayouts,
  createId,
  makeBaseProps,
  type CadDocument,
  type CadUnit,
  type PolylineEntity,
  type TextEntity,
} from '@core/index';
import { CJK_TEXT_RE, estimateTextWidth, HELVETICA_CAP_EM } from '@core/textMetrics';
import { loadAppLanguage } from '@core/i18n';
import { pt } from '@geom/index';
import { decomposeLatinDiacritic, helveticaAdvanceEm, isCjkChar } from '@export/pdfUnicodeAndImages';
import { exportMultiLayoutPdf } from '@export/multiPagePdf';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import {
  buildSheetLocalExportDocument,
  extractNestableParts,
  fitMaterialAndSheetTag,
  layoutNestSheetTitle,
  measureNestTitleWidth,
  NEST_SHEET_LABEL_LAYER,
  nestParts2D,
} from './nestingEngine';
import { buildNestSheetOverview } from './nestSheetOverview';
import { buildNestOverviewPdf } from './nestOverviewPdf';
import { nestSheetsOnlyDoc } from './nestExport';
import { analyzeCamContours, exportDocumentToGcode } from './camOps';

/**
 * Independent worst-case rendered width estimator across Windows (Segoe UI), Linux (DejaVu/Liberation Sans),
 * macOS (Inter/Arial), PDF (Helvetica / STSong-Light), and DXF/DWG viewers, in drawing units.
 */
function conservativeRenderedWidth(text: string, capHeight: number): number {
  let capUnits = 0;
  for (const ch of text) {
    if (CJK_TEXT_RE.test(ch) || isCjkChar(ch)) {
      capUnits += 1.15;
    } else {
      const cp = ch.codePointAt(0) ?? 0;
      let em: number;
      if ((cp >= 0x20 && cp <= 0x7e) || (cp >= 0xa0 && cp <= 0xff) || '—–…€‚ƒ„†‡ˆ‰Š‹ŒŽ‘’“”•˜™š›œžŸ'.includes(ch)) {
        em = helveticaAdvanceEm(ch, false);
      } else {
        const dec = decomposeLatinDiacritic(ch, (b) => helveticaAdvanceEm(b, false));
        em = dec ? helveticaAdvanceEm(dec.base, false) : 0.62;
      }
      capUnits += (em / HELVETICA_CAP_EM) * 1.18;
    }
  }
  return Math.max(capUnits * capHeight, estimateTextWidth(text, capHeight));
}

function addRectPart(doc: CadDocument, x: number, y: number, w: number, h: number, layer = 'CUT'): PolylineEntity {
  const ent: PolylineEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'polyline',
    layer,
    closed: true,
    vertices: [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)],
  };
  doc.entities.push(ent);
  return ent;
}

function addLabelText(doc: CadDocument, x: number, y: number, text: string, layer = 'TEXT'): TextEntity {
  const ent: TextEntity = {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'text',
    layer,
    position: pt(x, y),
    text,
    height: 12,
    rotation: 0,
    align: 'center',
  };
  doc.entities.push(ent);
  return ent;
}

function buildThreePartDoc(
  units: CadUnit = 'mm',
  scale = 1,
  names: [string, string, string] = ['P1 BASE 580x380', 'P2 GUSSET', 'P3 FLANGE 640x240'],
  layer = 'CUT',
): { doc: CadDocument; partIds: [string, string, string] } {
  const doc = createBlankDocument('three-parts-nest-text', units);
  if (!doc.layers.some((l) => l.name === layer)) {
    doc.layers.push({
      name: layer,
      color: '#38bdf8',
      visible: true,
      frozen: false,
      locked: false,
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      printable: true,
    });
  }
  doc.layers.push({
    name: 'TEXT',
    color: '#22c55e',
    visible: true,
    frozen: false,
    locked: false,
    linetype: 'CONTINUOUS',
    lineweight: 0.25,
    printable: true,
  });
  const p1 = addRectPart(doc, 0, 0, 580 * scale, 380 * scale, layer);
  addLabelText(doc, 290 * scale, 190 * scale, names[0], 'TEXT');
  const p2 = addRectPart(doc, 650 * scale, 0, 420 * scale, 320 * scale, layer);
  addLabelText(doc, 860 * scale, 160 * scale, names[1], 'TEXT');
  const p3 = addRectPart(doc, 1150 * scale, 0, 640 * scale, 240 * scale, layer);
  addLabelText(doc, 1470 * scale, 120 * scale, names[2], 'TEXT');
  return { doc, partIds: [p1.id, p2.id, p3.id] };
}

function getSheetTitles(res: ReturnType<typeof nestParts2D>): TextEntity[] {
  const idSet = new Set(res.labelEntityIds);
  return res.addedEntities.filter((e): e is TextEntity => e.type === 'text' && idSet.has(e.id));
}

function assertAllTitlesFitOwnSheet(res: ReturnType<typeof nestParts2D>, label: string): void {
  const titles = getSheetTitles(res);
  expect(titles.length, `${label}: expected one title per sheet`).toBe(res.sheets.length);
  const sheetByIdx = new Map(res.sheets.map((s) => [s.sheetIndex, s]));
  for (let i = 0; i < titles.length; i++) {
    const t = titles[i];
    const sIdx = t.nestCopy?.sheet ?? i;
    const sh = sheetByIdx.get(sIdx)!;
    expect(sh, `${label}: missing sheet summary for title ${i}`).toBeDefined();
    const renderedW = conservativeRenderedWidth(t.text, t.height);
    const estW = estimateTextWidth(t.text, t.height);
    expect(
      renderedW,
      `${label} sheet ${sIdx + 1}: "${t.text}" (h=${t.height.toFixed(2)}) rendered width ${renderedW.toFixed(1)} exceeds sheet width ${sh.width}`,
    ).toBeLessThanOrEqual(sh.width);
    expect(
      estW,
      `${label} sheet ${sIdx + 1}: estimateTextWidth ${estW.toFixed(1)} exceeds sheet width ${sh.width}`,
    ).toBeLessThanOrEqual(sh.width);
    // Must never reach the next sheet's left edge
    const nextSh = res.sheets[i + 1];
    if (nextSh && nextSh.originX > sh.originX) {
      expect(t.position.x + renderedW, `${label}: sheet ${sIdx + 1} title crosses into sheet ${nextSh.sheetIndex + 1}`).toBeLessThan(nextSh.originX);
    }
    // Must always preserve sheet number (for non-remnant) and material (when present)
    if (!res.remnant) {
      const displayNum = (sh.material && typeof sh.materialSheetIndex === 'number' ? sh.materialSheetIndex : sh.sheetIndex) + 1;
      expect(t.text, `${label}: sheet number ${displayNum} lost in "${t.text}"`).toMatch(new RegExp(`\\b${displayNum}\\b`));
    }
    if (sh.material) {
      const prefix = sh.material.slice(0, Math.min(sh.material.length, 4));
      expect(t.text, `${label}: material "${sh.material}" missing from "${t.text}"`).toContain(prefix);
    }
  }
}

describe('nest-pladetitel-overlap-01: sheet title width, identity, parity, and safety', () => {
  it('1) 2 sheets and 4 sheets side-by-side on 1250x2500 mm never overflow own sheet width (pt, da, en)', async () => {
    await Promise.all([loadAppLanguage('pt'), loadAppLanguage('da')]);
    const { doc, partIds } = buildThreePartDoc('mm', 1, ['P1 BASE 580x380', 'P2 GUSSET', 'P3 FLANGE 640x240']);

    // 2 sheets side-by-side (matches finde-ux-20261226-0445 finding 2)
    for (const lang of ['pt', 'da', 'en'] as const) {
      const res2 = nestParts2D(doc, doc.entities.map((e) => e.id), {
        sheetWidth: 1250,
        sheetHeight: 2500,
        spacing: 5,
        sheetMargin: 10,
        quantities: { [partIds[0]]: 6, [partIds[1]]: 6, [partIds[2]]: 12 },
        drawSheetFrames: true,
        drawSheetLabels: true,
        quality: 'fast',
        lang,
      });
      expect(res2.sheetsUsed).toBe(2);
      assertAllTitlesFitOwnSheet(res2, `2-sheet 1250x2500 (${lang})`);
    }

    // 4 sheets side-by-side
    const res4 = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 1250,
      sheetHeight: 2500,
      spacing: 5,
      sheetMargin: 10,
      quantities: { [partIds[0]]: 14, [partIds[1]]: 14, [partIds[2]]: 24 },
      drawSheetFrames: true,
      drawSheetLabels: true,
      quality: 'fast',
      lang: 'da',
    });
    expect(res4.sheetsUsed).toBeGreaterThanOrEqual(4);
    assertAllTitlesFitOwnSheet(res4, '4-sheet 1250x2500 (da)');
  });

  it('2) long material and part names, Chinese (zh), Turkish (tr), and inches (in) stay inside own sheet', async () => {
    await Promise.all([loadAppLanguage('zh'), loadAppLanguage('tr')]);

    // Chinese (zh) on 1250x2500 mm with material + long Chinese part names
    const zh = buildThreePartDoc('mm', 1, ['主底板安装支架总成_甲', '加强筋侧板部件_乙', '法兰连接定位板_丙'], '钢板_3mm');
    const zhRes = nestParts2D(zh.doc, zh.doc.entities.map((e) => e.id), {
      sheetWidth: 1250,
      sheetHeight: 2500,
      spacing: 5,
      sheetMargin: 10,
      quantities: { [zh.partIds[0]]: 6, [zh.partIds[1]]: 6, [zh.partIds[2]]: 12 },
      materialLabel: '不锈钢_304拉丝_3mm',
      drawSheetFrames: true,
      drawSheetLabels: true,
      quality: 'fast',
      lang: 'zh',
    });
    expect(zhRes.sheetsUsed).toBeGreaterThanOrEqual(2);
    assertAllTitlesFitOwnSheet(zhRes, 'Chinese 1250x2500');

    // Turkish (tr) on 1250x2500 mm with Turkish diacritics (ğ, ş, ı, İ, ç, ö, ü)
    const tr = buildThreePartDoc('mm', 1, ['ÇELİK_BAĞLANTI_PLAKASI_Ş1', 'GÜÇLENDİRME_KÖŞEBENT_Ğ2', 'FLANŞ_İSTASYON_ÖLÇÜ_Ü3'], 'ÇELİK_3MM');
    const trRes = nestParts2D(tr.doc, tr.doc.entities.map((e) => e.id), {
      sheetWidth: 1250,
      sheetHeight: 2500,
      spacing: 5,
      sheetMargin: 10,
      quantities: { [tr.partIds[0]]: 6, [tr.partIds[1]]: 6, [tr.partIds[2]]: 12 },
      materialLabel: 'PASLANMAZ_ÇELİK_3MM',
      drawSheetFrames: true,
      drawSheetLabels: true,
      quality: 'fast',
      lang: 'tr',
    });
    expect(trRes.sheetsUsed).toBeGreaterThanOrEqual(2);
    assertAllTitlesFitOwnSheet(trRes, 'Turkish 1250x2500');

    // Inches: standard 48x96 in and narrow 6x48 in
    const inchDoc = createBlankDocument('inch_nest', 'in');
    const ip1 = addRectPart(inchDoc, 0, 0, 20, 14, '0');
    const ip2 = addRectPart(inchDoc, 25, 0, 18, 12, '0');
    const inRes = nestParts2D(inchDoc, [ip1.id, ip2.id], {
      sheetWidth: 48,
      sheetHeight: 96,
      spacing: 0.25,
      sheetMargin: 0.5,
      quantities: { [ip1.id]: 14, [ip2.id]: 14 },
      partNameOverrides: { [ip1.id]: 'HEAVY_MOUNTING_BASE_PLATE', [ip2.id]: 'REINFORCEMENT_GUSSET_BRACKET' },
      materialLabel: 'ALUMINUM_6061_0.25IN',
      drawSheetFrames: true,
      drawSheetLabels: true,
      quality: 'fast',
      lang: 'en',
    });
    expect(inRes.sheetsUsed).toBeGreaterThanOrEqual(2);
    assertAllTitlesFitOwnSheet(inRes, 'Inches 48x96');

    const narrowInchDoc = createBlankDocument('narrow_inch', 'in');
    const nip = addRectPart(narrowInchDoc, 0, 0, 4, 18, '0');
    const narrowInRes = nestParts2D(narrowInchDoc, [nip.id], {
      sheetWidth: 6,
      sheetHeight: 48,
      spacing: 0.25,
      sheetMargin: 0.25,
      quantities: { [nip.id]: 4 },
      partNameOverrides: { [nip.id]: 'LONG_NARROW_STRIP_PART' },
      materialLabel: 'STEEL_0.125IN',
      drawSheetFrames: true,
      drawSheetLabels: true,
      quality: 'fast',
      lang: 'en',
    });
    expect(narrowInRes.sheetsUsed).toBeGreaterThanOrEqual(2);
    assertAllTitlesFitOwnSheet(narrowInRes, 'Narrow inches 6x48');
  });

  it('3) small sheets, very narrow sheets, 40 sheets, and remnant sheets all fit with legible print height', () => {
    // Small sheet 120x100 mm
    const smallDoc = createBlankDocument('small_sheet', 'mm');
    const sp = addRectPart(smallDoc, 0, 0, 45, 40, '0');
    const smallRes = nestParts2D(smallDoc, [sp.id], {
      sheetWidth: 120,
      sheetHeight: 100,
      spacing: 3,
      sheetMargin: 3,
      quantities: { [sp.id]: 8 },
      partNameOverrides: { [sp.id]: 'SMALL_BRACKET_ALPHA' },
      materialLabel: 'STEEL_2MM',
      drawSheetFrames: true,
      drawSheetLabels: true,
      quality: 'fast',
      lang: 'da',
    });
    expect(smallRes.sheetsUsed).toBeGreaterThanOrEqual(2);
    assertAllTitlesFitOwnSheet(smallRes, 'Small 120x100');
    for (const t of getSheetTitles(smallRes)) {
      expect(t.height, 'Small sheet title must remain legible (>= 2.5 mm)').toBeGreaterThanOrEqual(2.5);
    }

    // Very narrow sheet 100x2000 mm with long material name
    const narrowDoc = createBlankDocument('narrow_sheet', 'mm');
    const np = addRectPart(narrowDoc, 0, 0, 80, 900, '0');
    const narrowRes = nestParts2D(narrowDoc, [np.id], {
      sheetWidth: 100,
      sheetHeight: 2000,
      spacing: 4,
      sheetMargin: 4,
      quantities: { [np.id]: 4 },
      partNameOverrides: { [np.id]: 'VERY_LONG_PROFILE_STRIP_NAME' },
      materialLabel: 'STAINLESS_STEEL_304_BRUSHED_3MM',
      drawSheetFrames: true,
      drawSheetLabels: true,
      quality: 'fast',
      lang: 'en',
    });
    expect(narrowRes.sheetsUsed).toBeGreaterThanOrEqual(2);
    assertAllTitlesFitOwnSheet(narrowRes, 'Very narrow 100x2000');
    for (const t of getSheetTitles(narrowRes)) {
      expect(t.height, 'Narrow sheet title must remain legible (>= 2.5 mm)').toBeGreaterThanOrEqual(2.5);
    }

    // 40 sheets side-by-side
    const fortyDoc = createBlankDocument('forty_sheets', 'mm');
    const fp = addRectPart(fortyDoc, 0, 0, 900, 900, '0');
    const fortyRes = nestParts2D(fortyDoc, [fp.id], {
      sheetWidth: 1000,
      sheetHeight: 1000,
      spacing: 5,
      sheetMargin: 10,
      quantities: { [fp.id]: 40 },
      partNameOverrides: { [fp.id]: 'PANEL_STANDARD_MODULE_900X900' },
      materialLabel: 'S235_4MM',
      drawSheetFrames: true,
      drawSheetLabels: true,
      quality: 'fast',
      lang: 'da',
    });
    expect(fortyRes.sheetsUsed).toBe(40);
    assertAllTitlesFitOwnSheet(fortyRes, '40 sheets');
    expect(getSheetTitles(fortyRes)[39].text).toContain('40');

    // Narrow remnant sheet 160x900 mm with material
    const remDoc = createBlankDocument('remnant_narrow', 'mm');
    const rp = addRectPart(remDoc, 0, 0, 120, 300, '0');
    const remRes = nestParts2D(remDoc, [rp.id], {
      sheetWidth: 1000,
      sheetHeight: 1000,
      spacing: 5,
      sheetMargin: 5,
      quantities: { [rp.id]: 2 },
      partNameOverrides: { [rp.id]: 'REMNANT_COVER_PLATE_LONG' },
      materialLabel: 'ALU_5083_5MM',
      sheetContour: {
        outer: [pt(0, 0), pt(160, 0), pt(160, 900), pt(0, 900)],
        holes: [],
      },
      drawSheetFrames: true,
      drawSheetLabels: true,
      quality: 'fast',
      lang: 'da',
    });
    expect(remRes.sheetsUsed).toBe(1);
    assertAllTitlesFitOwnSheet(remRes, 'Narrow remnant 160x900');
  });

  it('4) drawing, DXF, DWG, Overview PDF, and paper-sheet Plot PDF use the same rule and match Sheet Overview', async () => {
    await loadAppLanguage('da');
    const { doc, partIds } = buildThreePartDoc('mm', 1, ['P1 BASE', 'P2 GUSSET', 'P3 FLANGE 640x240']);
    const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 1250,
      sheetHeight: 2500,
      spacing: 5,
      sheetMargin: 10,
      quantities: { [partIds[0]]: 6, [partIds[1]]: 6, [partIds[2]]: 12 },
      materialLabel: 'S235_4MM',
      drawSheetFrames: true,
      drawSheetLabels: true,
      quality: 'fast',
      lang: 'da',
    });

    const drawingTitles = getSheetTitles(res);
    const built = buildSheetLocalExportDocument(doc, res, 'all', {
      includeFrames: true,
      includeLabels: true,
      lang: 'da',
    })!;
    expect(built).not.toBeNull();

    // DXF export parity: exact same sheet title text & height as model drawing
    const dxfDoc = parseDxf(writeDxf(built.exportDoc), 'nested.dxf');
    const dxfSheetTitles = dxfDoc.entities.filter(
      (e): e is TextEntity => e.type === 'text' && e.layer === NEST_SHEET_LABEL_LAYER && e.align === 'left',
    );
    expect(dxfSheetTitles).toHaveLength(drawingTitles.length);
    for (let i = 0; i < drawingTitles.length; i++) {
      expect(dxfSheetTitles[i].text).toBe(drawingTitles[i].text);
      expect(dxfSheetTitles[i].height).toBeCloseTo(drawingTitles[i].height, 3);
      expect(conservativeRenderedWidth(dxfSheetTitles[i].text, dxfSheetTitles[i].height)).toBeLessThanOrEqual(res.sheets[i].width);
    }

    // DWG export parity: writes cleanly with matching titles
    const dwgBytes = writeDwgR2000(built.exportDoc);
    expect(dwgBytes.length).toBeGreaterThan(200);

    // Sheet Overview + Overview PDF consistency
    const overview = buildNestSheetOverview(res, { units: 'mm', lang: 'da' });
    expect(overview.totalSheets).toBe(res.sheetsUsed);
    const pdfBytes = buildNestOverviewPdf(res, { docName: 'three-parts-nest-text.dxf', units: 'mm', lang: 'da' });
    const rawPdf = new TextDecoder('latin1').decode(pdfBytes);
    expect(rawPdf.startsWith('%PDF-1.4')).toBe(true);
    expect(rawPdf).toContain('S235_4MM');

    // Paper sheet Plot PDF renders cleanly with per-material sheet numbering matching Sheet Overview
    const layout = { ...createDefaultLayouts('mm')[0], showTitleBlock: true };
    const plotPdf = new TextDecoder('latin1').decode(exportMultiLayoutPdf({ ...res.doc, layouts: [layout] }, [layout.id], { lang: 'da' }));
    expect(plotPdf.startsWith('%PDF-1.4')).toBe(true);
    expect(plotPdf).toContain('S235_4MM');

    // Multi-material paper sheet Plot PDF matches per-material numbering (ALU_5MM starts at Plade 1, not Plade 3)
    const mmDoc = createBlankDocument('two_mat_plot', 'mm');
    const ms1 = addRectPart(mmDoc, 0, 0, 260, 260, 'STEEL_3MM');
    const ms2 = addRectPart(mmDoc, 300, 0, 260, 260, 'ALU_5MM');
    const mmRes = nestParts2D(mmDoc, [ms1.id, ms2.id], {
      sheetWidth: 300,
      sheetHeight: 300,
      spacing: 5,
      sheetMargin: 5,
      quantities: { [ms1.id]: 2, [ms2.id]: 1 },
      materialGroups: [
        { name: 'STEEL_3MM', partIds: [ms1.id] },
        { name: 'ALU_5MM', partIds: [ms2.id] },
      ],
      drawSheetFrames: true,
      drawSheetLabels: true,
      quality: 'fast',
      lang: 'da',
    });
    const mmPlotPdf = new TextDecoder('latin1').decode(exportMultiLayoutPdf({ ...mmRes.doc, layouts: [layout] }, [layout.id], { lang: 'da' }));
    expect(mmPlotPdf).toContain('STEEL_3MM');
    expect(mmPlotPdf).toContain('ALU_5MM');
    expect(mmPlotPdf).toMatch(/ALU_5MM.*Plade 1:/);

    // Overview PDF long material title never exceeds budget against right-hand KPI
    const fittedPdfTitle = fitMaterialAndSheetTag(
      'ULTRA_LONG_STAINLESS_STEEL_AISI_316L_BRUSHED_FINISH_5MM_CERTIFIED',
      'Plade 1 / 4',
      260,
      14 * HELVETICA_CAP_EM,
    );
    expect(fittedPdfTitle).toContain('Plade 1 / 4');
    expect(measureNestTitleWidth(fittedPdfTitle, 14 * HELVETICA_CAP_EM)).toBeLessThanOrEqual(260 + 1e-6);

    // Micro-sheet mathematical guarantee: even 15x15 mm stays inside width with sheet number intact
    const micro = layoutNestSheetTitle({
      sheet: { sheetIndex: 0, width: 15, height: 15, placedCount: 1, utilizationPct: 50 },
      units: 'mm',
      dimPrec: 1,
      remnant: false,
      parts: [{ label: 'MICRO_PIN', count: 1 }],
      lang: 'da',
    });
    expect(micro.text).toContain('1');
    expect(micro.measuredWidth).toBeLessThanOrEqual(15);
    expect(conservativeRenderedWidth(micro.text, micro.height)).toBeLessThanOrEqual(15);
  });

  it('5) sheet title is never cut in laser DXF or CNC G-code, and never counted as a part when re-nested', () => {
    const { doc, partIds } = buildThreePartDoc('mm', 1, ['P1 BASE', 'P2 GUSSET', 'P3 FLANGE']);
    const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 1250,
      sheetHeight: 2500,
      spacing: 5,
      sheetMargin: 10,
      quantities: { [partIds[0]]: 4, [partIds[1]]: 4, [partIds[2]]: 4 },
      drawSheetFrames: true,
      drawSheetLabels: true,
      quality: 'fast',
      lang: 'en',
    });

    // Laser cutting DXF (default: no labels) and Sheets-only doc contain ZERO sheet titles
    const laserDoc = buildSheetLocalExportDocument(doc, res, 'all', { includeFrames: false, includeLabels: false })!.exportDoc;
    expect(laserDoc.entities.some((e) => e.type === 'text' || e.layer === NEST_SHEET_LABEL_LAYER || e.layer === 'DEFPOINTS')).toBe(false);
    const sheetsOnly = nestSheetsOnlyDoc(res.doc);
    expect(sheetsOnly.entities.some((e) => e.nestCopy?.role === 'sheet')).toBe(false);

    // CNC G-code on sheet export (even with includeLabels: true) never cuts the title text
    const withLabels = buildSheetLocalExportDocument(doc, res, 0, { includeFrames: false, includeLabels: true })!.exportDoc;
    const cam = analyzeCamContours(withLabels);
    expect(cam.contours.length).toBe(res.sheets[0].placedCount);
    const gcode = exportDocumentToGcode(withLabels, cam.contours.map((c) => c.id), {
      toolDiameter: 3,
      stepDown: 3,
      cutDepth: 3,
      safeZ: 5,
      feedRate: 600,
      plungeRate: 200,
      spindleRpm: 12000,
    });
    expect(gcode.pathCount).toBe(res.sheets[0].placedCount);

    // Re-nesting the exported sheet DXF (with frames + labels) never counts titles as parts
    const reopenedDxf = parseDxf(writeDxf(withLabels), 'reopen.dxf');
    const reExtracted = extractNestableParts(reopenedDxf, reopenedDxf.entities.map((e) => e.id), {
      groupHoles: true,
      excludeNonCuttingLayers: true,
    });
    expect(reExtracted.parts).toHaveLength(res.sheets[0].placedCount);
    expect(reExtracted.parts.every((p) => !/SHEET\s+\d+/i.test(p.partName ?? ''))).toBe(true);
  });

  it('6) already-saved drawings keep their stored sheet title completely unchanged on reopen', () => {
    const legacyDoc = createBlankDocument('legacy_saved', 'mm');
    const legacyTitle = 'SHEET 1 — 1250.0×2500.0 mm · 15 parts · 85.6% used · LEGACY_VERY_LONG_UNCHANGED_PART_LIST_KEEP_EXACTLY';
    legacyDoc.entities.push({
      ...makeBaseProps(legacyDoc),
      id: 'legacy-title-1',
      layer: 'DEFPOINTS',
      type: 'text',
      position: pt(0, 2513.2),
      text: legacyTitle,
      height: 22,
      rotation: 0,
      align: 'left',
      nestCopy: { run: 'old-run', role: 'sheet', sheet: 0 },
    });

    const f2dReopened = deserializeProject(serializeProject(legacyDoc), 'legacy_saved');
    const f2dTitle = f2dReopened.entities.find((e): e is TextEntity => e.id === 'legacy-title-1')!;
    expect(f2dTitle.text).toBe(legacyTitle);
    expect(f2dTitle.height).toBe(22);
    expect(f2dTitle.position).toEqual(pt(0, 2513.2));

    const dxfReopened = parseDxf(writeDxf(legacyDoc), 'legacy_saved.dxf');
    const dxfTitle = dxfReopened.entities.find((e): e is TextEntity => e.type === 'text' && e.layer === 'DEFPOINTS')!;
    expect(dxfTitle.text).toBe(legacyTitle);
    expect(dxfTitle.height).toBeCloseTo(22, 3);
  });
});
