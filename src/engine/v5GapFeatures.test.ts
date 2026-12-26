import { describe, expect, it, vi } from 'vitest';
import tauriConfRaw from '../../src-tauri/tauri.conf.json?raw';
import posixLauncherRaw from '../../desktop/launch-desk2d.sh?raw';
import {
  applyProjectionPoint2D,
  matRotate,
  matTranslate,
  pt,
  projectCircleToEllipse2D,
  projectEllipseToEllipse2D,
} from '@geom/index';
import {
  COMMAND_CATALOG,
  cloneEntity,
  createBlankDocument,
  createId,
  createPdfUnderlayEntity,
  entityBBox,
  explodeEntity,
  getPdfUnderlayFrameCorners,
  getPdfUnderlayWorldEntities,
  makeBaseProps,
  mirrorEntity,
  normalizeAppLanguage,
  parseRichMText,
  pickBestEntity,
  powerTrimAlongStroke,
  projectEntities2D,
  readAppLanguage,
  resolveCommandName,
  resolveSnap,
  richMTextToPlain,
  setPdfUnderlayClip,
  setPdfUnderlayPage,
  tUi,
  transformEntityByMatrix,
  writeAppLanguage,
} from '@core/index';
import {
  applyDataLinkToDocument,
  autoNumberSheetSet,
  computeTiledPdfGrid,
  createSheetSetProject,
  createZipArchive,
  deserializeProject,
  exportDocumentToPdf,
  exportDocumentToSvg,
  exportMultiLayoutPdf,
  exportTiledPdf,
  generateSheetSetTocTable,
  importAsciiPointsToDocument,
  parseAsciiPoints,
  parseAutoCadPlotStyleFile,
  parseDelimitedTable,
  parsePdfPagesForUnderlay,
  parseSheetSet,
  parseXlsxWorkbook,
  publishSheetSetToPdf,
  removeSheetSetEntry,
  reorderSheetSetEntry,
  resolveStbStyle,
  rgbaToBinaryMask,
  serializeCtbFile,
  serializeProject,
  serializeSheetSet,
  serializeStbFile,
  traceImageUnderlayEntity,
} from '@export/index';
import { adler32, deflateZlibStoredSync, inflateZlibSync } from '@export/pdfUnicodeAndImages';
import { writeDxf } from '@dxf/index';
import { exportDocumentToDwgModern, parseDwg } from '@dwg/index';
import * as dwgReader from '@dwg/reader';
import { CAM_TOOL_LIBRARY, exportDocumentToGcode, simulateGcodeToolpath } from '@cam/index';
import {
  buildInvoluteGearVertices,
  buildStandardPartBlock,
  insertStandardPartInDocument,
  PARAMETRIC_STANDARD_PART_COUNT,
  searchParametricStandardParts,
} from '@niche/index';
import { handleCommandInput, startCommand } from './commandRunner';
import { cpuNow } from '../test-support/cpuTime';

function bytesToLatin1(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

describe('Desk2D v4.1 / v5.0 Competitor-Gap Suite (GAP-01 – GAP-15)', () => {
  it('GAP-01: traces raster RGBA buffers and ImageEntity underlays into aligned world-space polylines', () => {
    const w = 24;
    const h = 24;
    const rgba = new Uint8ClampedArray(w * h * 4);
    rgba.fill(255); // white background
    // Draw a solid black 10x10 square in the center (x=7..16, y=7..16) + 1 isolated noise pixel
    for (let y = 7; y <= 16; y++) {
      for (let x = 7; x <= 16; x++) {
        const off = (y * w + x) * 4;
        rgba[off] = 0; rgba[off + 1] = 0; rgba[off + 2] = 0; rgba[off + 3] = 255;
      }
    }
    // Single speckle at (2,2) should be removed by despeckle
    const spOff = (2 * w + 2) * 4;
    rgba[spOff] = 0; rgba[spOff + 1] = 0; rgba[spOff + 2] = 0;

    const mask = rgbaToBinaryMask(rgba, w, h, { threshold: 128, despeckle: true });
    expect(mask[2 * w + 2]).toBe(0);
    expect(mask[10 * w + 10]).toBe(1);

    const doc = createBlankDocument('TraceTest', 'mm');
    const imgEnt = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'image' as const,
      position: pt(100, 50),
      width: 240,
      height: 240,
      rotation: 0,
      opacity: 0.7,
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      name: 'blueprint.png',
    };
    doc.entities.push(imgEnt);

    const traced = traceImageUnderlayEntity(doc, imgEnt, { width: w, height: h, rgba }, {
      threshold: 128,
      despeckle: true,
      simplifyEpsilon: 0.75,
      layer: 'TRACED_VECTORS',
    });
    expect(traced.contourCount).toBe(1);
    expect(traced.doc.layers.some((l) => l.name === 'TRACED_VECTORS')).toBe(true);
    const poly = traced.createdEntities[0];
    expect(poly.type).toBe('polyline');
    if (poly.type === 'polyline') {
      expect(poly.closed).toBe(true);
      // Verify traced coordinates land inside the ImageEntity's world footprint [100..340] x [50..290]
      for (const v of poly.vertices) {
        expect(v.x).toBeGreaterThanOrEqual(100);
        expect(v.x).toBeLessThanOrEqual(340);
        expect(v.y).toBeGreaterThanOrEqual(50);
        expect(v.y).toBeLessThanOrEqual(290);
      }
    }
    expect(resolveCommandName('TRACEBITMAP')).toBe('IMAGETRACE');
  });

  it('GAP-02: computes exact 1:1 tiled poster grid and exports multi-sheet PDF with crop marks', () => {
    const doc = createBlankDocument('PosterPlate', 'mm');
    // 500mm x 350mm rectangle in mm -> needs >1 A4 landscape sheet (printable 277x190mm)
    doc.entities.push({
      ...makeBaseProps(doc),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [pt(0, 0), pt(500, 0), pt(500, 350), pt(0, 350)],
    });

    const grid = computeTiledPdfGrid(doc, {
      paperSize: 'A4',
      orientation: 'landscape',
      scale: 1,
      marginMm: 10,
      overlapMm: 10,
    });
    expect(grid.cols).toBe(2);
    expect(grid.rows).toBe(2);
    expect(grid.totalSheets).toBe(4);

    const pdf = exportTiledPdf(doc, {
      paperSize: 'A4',
      orientation: 'landscape',
      scale: 1,
      overlapMm: 10,
      cropMarks: true,
    });
    const text = bytesToLatin1(pdf);
    expect(text).toContain('/Count 4');
    expect(text).toContain('Tile R1C1');
    expect(text).toContain('Tile R2C2');
    expect(resolveCommandName('POSTERPLOT')).toBe('TILEDPLOT');
  });

  it('GAP-03: PowerTrim trims multiple crossed lines in one atomic stroke and respects locked layers & Shift-Extend', () => {
    const doc = createBlankDocument('PowerTrimTest', 'mm');
    doc.layers.push({
      name: 'LOCKED_L',
      color: '#ff0000',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: true,
      printable: true,
    });
    const base = makeBaseProps(doc);
    // Vertical cutter at x = 50
    const cutter = { ...base, id: 'cut', type: 'line' as const, p1: pt(50, -20), p2: pt(50, 120) };
    // Two unlocked horizontal lines crossing x = 50, plus one locked line
    const l1 = { ...base, id: 'l1', type: 'line' as const, p1: pt(0, 20), p2: pt(100, 20) };
    const l2 = { ...base, id: 'l2', type: 'line' as const, p1: pt(0, 60), p2: pt(100, 60) };
    const locked = { ...base, id: 'lk', layer: 'LOCKED_L', type: 'line' as const, p1: pt(0, 90), p2: pt(100, 90) };
    doc.entities.push(cutter, l1, l2, locked);

    // Drag vertically at x = 80 across l1, l2, and locked
    const res = powerTrimAlongStroke(doc, [pt(80, 0), pt(80, 100)]);
    expect(res.modifiedCount).toBe(2);
    const nextL1 = res.doc.entities.find((e) => e.id === 'l1');
    const nextL2 = res.doc.entities.find((e) => e.id === 'l2');
    const nextLocked = res.doc.entities.find((e) => e.id === 'lk');
    expect(nextL1?.type === 'line' && Math.max(nextL1.p1.x, nextL1.p2.x)).toBeCloseTo(50, 3);
    expect(nextL2?.type === 'line' && Math.max(nextL2.p1.x, nextL2.p2.x)).toBeCloseTo(50, 3);
    expect(nextLocked?.type === 'line' && nextLocked.p2.x).toBe(100);

    // Shift-Extend mode extends a short line back to cutter
    const extDoc = createBlankDocument('PowerExtTest', 'mm');
    extDoc.entities.push(
      { ...makeBaseProps(extDoc), id: 'wall', type: 'line', p1: pt(100, 0), p2: pt(100, 100) },
      { ...makeBaseProps(extDoc), id: 'stub', type: 'line', p1: pt(0, 50), p2: pt(60, 50) },
    );
    const extRes = powerTrimAlongStroke(extDoc, [pt(50, 30), pt(50, 70)], { extendMode: true });
    expect(extRes.modifiedCount).toBe(1);
    const extended = extRes.doc.entities.find((e) => e.id === 'stub');
    expect(extended?.type === 'line' && extended.p2.x).toBeCloseTo(100, 3);
  });

  it('GAP-04: parses CSV/semicolon/whitespace survey points and imports as POINT, PLINE, or labeled points', () => {
    const csv = '# Survey points\nID;X;Y;Z;Note\nA1;10,5;20,25;101,3;Corner\nA2;50,0;20,25;101,5;Mid\nA3;50,0;80,0;102,0;End\n';
    const parsed = parseAsciiPoints(csv);
    expect(parsed.detectedDelimiter).toBe(';');
    expect(parsed.detectedFormat).toBe('id-xyz');
    expect(parsed.points).toHaveLength(3);
    expect(parsed.points[0].x).toBeCloseTo(10.5, 5);
    expect(parsed.points[0].y).toBeCloseTo(20.25, 5);
    expect(parsed.points[0].z).toBeCloseTo(101.3, 5);

    const doc = createBlankDocument('Survey', 'm');
    const lblRes = importAsciiPointsToDocument(doc, csv, { mode: 'points-and-labels', layer: 'SURVEY' });
    expect(lblRes.pointCount).toBe(3);
    expect(lblRes.createdIds).toHaveLength(6); // 3 POINT + 3 TEXT
    const textEnt = lblRes.doc.entities.find((e) => e.type === 'text');
    expect(textEnt?.type === 'text' && textEnt.text).toContain('A1');
    expect(textEnt?.type === 'text' && textEnt.text).toContain('Z=101.3');

    const plRes = importAsciiPointsToDocument(doc, csv, { mode: 'closed-polyline' });
    const pl = plRes.doc.entities.find((e) => e.type === 'polyline');
    expect(pl?.type === 'polyline' && pl.closed && pl.vertices.length === 3).toBe(true);
  });

  it('GAP-05: exports PDF with toggleable OCG CAD layers (incl. UTF-16BE Danish names) and honest archival XMP + embedded sRGB ICC metadata', () => {
    const doc = createBlankDocument('LayersPdfA', 'mm');
    doc.layers.push({
      name: 'VÆGGE_ØST',
      color: '#ef4444',
      linetype: 'CONTINUOUS',
      lineweight: 0.35,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    });
    doc.entities.push(
      { ...makeBaseProps(doc), id: createId(), layer: '0', type: 'line', p1: pt(0, 0), p2: pt(100, 0) },
      { ...makeBaseProps(doc), id: createId(), layer: 'VÆGGE_ØST', type: 'line', p1: pt(0, 0), p2: pt(0, 80) },
      {
        ...makeBaseProps(doc),
        id: createId(),
        layer: '0',
        type: 'mtext',
        position: pt(10, 40),
        text: '{\\fInter|b1;TITLE}\\P\\LNote\\l \\S3/4;',
        height: 5,
        width: 80,
        rotation: 0,
        lineSpacing: 1.35,
      },
    );

    const pdfOcg = bytesToLatin1(exportMultiLayoutPdf(doc, undefined, { includeLayers: true }));
    expect(pdfOcg.startsWith('%PDF-1.5')).toBe(true);
    expect(pdfOcg).toContain('/Type /OCG');
    // Non-ASCII Danish layer name must be UTF-16BE hex encoded (<FEFF...>)
    expect(pdfOcg).toContain('/Name <FEFF');
    expect(pdfOcg).toContain('/OCProperties');
    expect(pdfOcg).toContain('/OC /OC_L0 BDC');
    expect(pdfOcg).toContain('EMC');
    // Rich MTEXT rendered into PDF without raw MTEXT escape tokens!
    expect(pdfOcg).toContain('(TITLE) Tj');
    expect(pdfOcg).toContain('(Note) Tj');
    expect(pdfOcg).not.toContain('{\\fInter');
    expect(pdfOcg).not.toContain('\\S3/4;');

    const pdfArchival = bytesToLatin1(exportMultiLayoutPdf(doc, undefined, { includeLayers: false, pdfA: true }));
    expect(pdfArchival.startsWith('%PDF-1.4')).toBe(true);
    expect(pdfArchival).toContain('/Metadata ');
    expect(pdfArchival).toContain('/OutputIntents');
    expect(pdfArchival).toContain('/DestOutputProfile');
    expect(pdfArchival).toContain('sRGB IEC61966-2.1');
    expect(pdfArchival).toContain('/ID [<');
    // Must NOT emit fraudulent PDF/A conformance claims when Base14 fonts are unembedded!
    expect(pdfArchival).not.toContain('<pdfaid:conformance>');
    expect(pdfArchival).not.toContain('/MarkInfo << /Marked true >>');

    const pdfArchivalLayers = bytesToLatin1(exportMultiLayoutPdf(doc, undefined, { includeLayers: true, pdfA: true }));
    expect(pdfArchivalLayers.startsWith('%PDF-1.5')).toBe(true);
    expect(pdfArchivalLayers).toContain('/OCProperties');
    expect(pdfArchivalLayers).toContain('/DestOutputProfile');
  });

  it('GAP-06: supports English & Danish UI i18n with storage persistence while keeping CAD commands international', () => {
    const store = new Map<string, string>();
    const mockStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
    };
    expect(readAppLanguage(mockStorage)).toBe('en');
    expect(writeAppLanguage('da', mockStorage)).toBe('da');
    expect(readAppLanguage(mockStorage)).toBe('da');
    expect(normalizeAppLanguage('Dansk')).toBe('da');
    expect(tUi('dialog.plot.tiled', 'da')).toContain('1:1');
    expect(tUi('dialog.plot.tiled', 'en')).toContain('Tiled');
    expect(resolveCommandName('LINE')).toBe('LINE');
    expect(resolveCommandName('LANG')).toBe('LANGUAGE');
  });

  it('GAP-07: attaches a live multi-page PDF underlay with OSNAP snapping, PDFCLIP, page switch, EXPLODE & .f2d round-trip', async () => {
    const srcDoc = createBlankDocument('PdfUnderlaySrc', 'mm');
    srcDoc.entities.push({
      ...makeBaseProps(srcDoc),
      id: createId(),
      type: 'line',
      p1: pt(0, 0),
      p2: pt(100, 0),
    });
    const pdfBytes = exportDocumentToPdf(srcDoc, { ...srcDoc.layouts[0], showTitleBlock: false });
    const parsed = await parsePdfPagesForUnderlay(pdfBytes);
    expect(parsed.pageCount).toBe(1);
    expect(parsed.pages[0].length).toBeGreaterThan(0);

    let hostDoc = createBlankDocument('Host', 'mm');
    const attached = createPdfUnderlayEntity(hostDoc, {
      fileName: 'plan.pdf',
      pages: [parsed.pages[0], []],
      width: parsed.widthMm,
      height: parsed.heightMm,
    });
    hostDoc = attached.doc;
    expect(attached.entity.type).toBe('pdfunderlay');
    expect(attached.entity.pageCount).toBe(2);

    // OSNAP snaps onto PDF underlay frame / geometry endpoints
    const snap = resolveSnap(pt(0.2, 0.2), hostDoc, 1);
    expect(snap.kind).toBe('endpoint');

    // Clip & switch page
    hostDoc = setPdfUnderlayClip(hostDoc, attached.entity.id, [pt(0, 0), pt(100, 0), pt(100, 100), pt(0, 100)]);
    hostDoc = setPdfUnderlayPage(hostDoc, attached.entity.id, 2);
    const updated = hostDoc.entities.find((e) => e.id === attached.entity.id);
    expect(updated?.type === 'pdfunderlay' && updated.pageNumber === 2 && updated.clipPolygon?.length === 4).toBe(true);

    // .f2d serialization round-trip preserves pdfunderlay
    const restored = deserializeProject(serializeProject(hostDoc));
    const roundTripped = restored.entities.find((e) => e.id === attached.entity.id);
    expect(roundTripped?.type).toBe('pdfunderlay');

    // Switch back to page 1 and EXPLODE to editable CAD entities
    hostDoc = setPdfUnderlayPage(hostDoc, attached.entity.id, 1);
    const p1Ent = hostDoc.entities.find((e) => e.id === attached.entity.id)!;
    const exploded = explodeEntity(p1Ent, hostDoc);
    expect(exploded && exploded.length > 0).toBe(true);
  });

  it('GAP-08: round-trips genuine zlib-compressed AutoCAD .ctb & named .stb plot style files and applies STB in PDF', () => {
    const ctbBytes = serializeCtbFile([
      { aci: 1, sourceColor: '#ff0000', outputColor: '#000000', lineweightMm: 0.5, screening: 80, grayscale: false },
      { aci: 3, sourceColor: '#00ff00', outputColor: '#1e40af', lineweightMm: 0.18, screening: 100, grayscale: true },
    ]);
    expect(bytesToLatin1(ctbBytes.subarray(0, 32))).toContain('PIAFILEVERSION_2.0,CTBVER1');
    const parsedCtb = parseAutoCadPlotStyleFile(ctbBytes, 'studio.ctb');
    expect(parsedCtb.kind).toBe('ctb');
    const pen1 = parsedCtb.ctbTable.find((e) => e.aci === 1);
    expect(pen1?.outputColor).toBe('#000000');
    expect(pen1?.lineweightMm).toBeCloseTo(0.5, 2);
    expect(pen1?.screening).toBe(80);
    const pen3 = parsedCtb.ctbTable.find((e) => e.aci === 3);
    expect(pen3?.outputColor).toBe('#1e40af');
    expect(pen3?.grayscale).toBe(true);

    const stbBytes = serializeStbFile([
      { name: 'HeavyCut', outputColor: '#000000', lineweightMm: 0.7, screening: 100 },
      { name: 'HalfTone', outputColor: '#333333', lineweightMm: 0.13, screening: 50 },
    ]);
    expect(bytesToLatin1(stbBytes.subarray(0, 32))).toContain('PIAFILEVERSION_2.0,STBVER1');
    const parsedStb = parseAutoCadPlotStyleFile(stbBytes, 'office.stb');
    expect(parsedStb.kind).toBe('stb');
    expect(parsedStb.stbTable.map((s) => s.name)).toEqual(['HeavyCut', 'HalfTone']);
    const resolved = resolveStbStyle('#ff0000', 0.25, 'HeavyCut', parsedStb.stbTable);
    expect(resolved.matched).toBe(true);
    expect(resolved.color).toBe('#000000');
    expect(resolved.lineweight).toBeCloseTo(0.7, 2);
  });

  it('GAP-09: manages multi-file Sheet Sets (.f2dst), auto-numbers, generates TOC table, and publishes merged PDF', () => {
    const d1 = createBlankDocument('Floor1', 'mm');
    d1.layouts = [d1.layouts[0]];
    d1.entities.push({ ...makeBaseProps(d1), id: createId(), type: 'line', p1: pt(0, 0), p2: pt(100, 0) });
    const d2 = createBlankDocument('RoofPlan', 'mm');
    d2.layouts = [d2.layouts[0]];
    d2.entities.push({ ...makeBaseProps(d2), id: createId(), type: 'circle', center: pt(50, 50), radius: 25 });

    const ssm = createSheetSetProject('Villa North', [
      { fileName: 'Floor1.f2d', doc: d1 },
      { fileName: 'RoofPlan.f2d', doc: d2 },
    ]);
    expect(ssm.sheets.map((s) => s.sheetNumber)).toEqual(['A-001', 'A-002']);
    reorderSheetSetEntry(ssm, 0, 1);
    autoNumberSheetSet(ssm, 'S-', 10, 3);
    expect(ssm.sheets.map((s) => s.sheetNumber)).toEqual(['S-010', 'S-011']);
    expect(ssm.sheets[0].fileName).toBe('RoofPlan.f2d');

    const toc = generateSheetSetTocTable(d1, ssm);
    expect(toc.type).toBe('table');
    expect(toc.rows).toBe(3); // header + 2 sheets
    expect(toc.cells[1][0]).toBe('S-010');

    const mergedPdf = bytesToLatin1(publishSheetSetToPdf(ssm, { includeLayers: true }));
    expect(mergedPdf).toContain('/Count 2');
    expect(mergedPdf).toContain('/OCProperties');

    const reloaded = parseSheetSet(serializeSheetSet(ssm));
    expect(reloaded.name).toBe('Villa North');
    expect(reloaded.sheets).toHaveLength(2);
  });

  it('GAP-10: projects 2D circles analytically into exact isometric ellipses (sqrt(3) ratio) and runs ISOPROJECT CLI', () => {
    // A circle of radius 100 projected onto iso-top MUST have exact ellipse ratio rx / ry = sqrt(3) and rotation = 0!
    const isoCircle = projectCircleToEllipse2D(pt(0, 0), 100, pt(0, 0), 'iso-top');
    expect(isoCircle.rx / isoCircle.ry).toBeCloseTo(Math.sqrt(3), 5);
    expect(isoCircle.rx).toBeCloseTo(100 * Math.sqrt(1.5), 4);
    expect(isoCircle.ry).toBeCloseTo(100 * Math.sqrt(0.5), 4);

    const doc = createBlankDocument('IsoTest', 'mm');
    const cId = createId();
    const lId = createId();
    doc.entities.push(
      { ...makeBaseProps(doc), id: cId, type: 'circle', center: pt(50, 50), radius: 20 },
      { ...makeBaseProps(doc), id: lId, type: 'line', p1: pt(0, 0), p2: pt(100, 0) },
    );

    const st = startCommand('ISOPROJECT', doc, new Set([cId, lId]));
    expect(st.nextState?.name).toBe('ISOPROJECT');
    const place = handleCommandInput(st.nextState!, 'RIGHT', doc, null, 5);
    expect(place.nextState?.mode).toBe('PLACE');
    // Enter = place the projection beside the original (never on top of it)
    const step = handleCommandInput(place.nextState!, '', doc, null, 5);
    const nextDoc = step.docPatch!(doc);
    const projectedEllipse = nextDoc.entities.find((e) => e.type === 'ellipse');
    expect(projectedEllipse).toBeDefined();

    // Cylinder wrap mode
    const cylRes = projectEntities2D(doc, [lId], { mode: 'cylinder', cylinderRadius: 80, keepOriginal: true });
    expect(cylRes.createdIds).toHaveLength(1);
  });

  it('GAP-11: parses Rich MTEXT formatting + stacked fractions and imports real .xlsx OOXML ZIP workbooks via DATALINK', () => {
    const rich = '{\\fInter|b1;HEADER}\\P\\LUnderlined\\l \\S3/4;\\P- First item';
    const lines = parseRichMText(rich);
    expect(lines).toHaveLength(3);
    expect(lines[0].spans[0].bold).toBe(true);
    expect(lines[1].spans[0].underline).toBe(true);
    expect(lines[1].spans[2].stack).toEqual({ top: '3', bottom: '4', divider: '/' });
    expect(lines[2].isBullet).toBe(true);
    expect(richMTextToPlain(rich)).toContain('3/4');

    const mDoc = createBlankDocument('RichText', 'mm');
    mDoc.entities.push({
      ...makeBaseProps(mDoc),
      id: createId(),
      type: 'mtext',
      position: pt(0, 0),
      text: rich,
      height: 5,
      width: 100,
      rotation: 0,
      lineSpacing: 1.35,
    });
    const svg = exportDocumentToSvg(mDoc);
    expect(svg).toContain('font-weight="700"');
    expect(svg).toContain('text-decoration="underline"');

    // Build a genuine .xlsx OOXML ZIP archive in memory (stored ZIP) and verify pure-TS parser!
    const xlsxBytes = createZipArchive([
      {
        name: 'xl/workbook.xml',
        data: '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="BOM" sheetId="1" r:id="rId1"/></sheets></workbook>',
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        data: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      },
      {
        name: 'xl/sharedStrings.xml',
        data: '<sst><si><t>Part</t></si><si><t>Qty</t></si><si><t>Flange &amp; Bolt</t></si></sst>',
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        data: '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>12</v></c></row></sheetData></worksheet>',
      },
    ]);
    const parsedXlsx = parseXlsxWorkbook(xlsxBytes);
    expect(parsedXlsx.sheetName).toBe('BOM');
    expect(parsedXlsx.rows).toEqual([
      ['Part', 'Qty'],
      ['Flange & Bolt', '12'],
    ]);
    const linked = applyDataLinkToDocument(mDoc, xlsxBytes, { sourceName: 'parts.xlsx' });
    expect(linked.tableId).toBeTruthy();
    expect(linked.rows).toBe(2);
    expect(linked.cols).toBe(2);
  });

  it('GAP-12: supports AC1024/AC1032 DXF versions and native DWG encoder bridge with honest AC1004 fallback & header validation', async () => {
    const doc = createBlankDocument('ModernDwg', 'mm');
    doc.entities.push({ ...makeBaseProps(doc), id: createId(), type: 'line', p1: pt(0, 0), p2: pt(50, 0) });

    const dxf2018 = writeDxf(doc, { version: 'AC1032' });
    expect(dxf2018).toContain('AC1032');
    // Standard DXF $DWGCODEPAGE for R2007+ is ANSI_1252 while file bytes are UTF-8
    expect(dxf2018).toContain('ANSI_1252');

    // Without native encoder: honest R2000 (AC1015) fallback + AC1015 default / explicit AC1032 companion DXF
    const fallbackRes = await exportDocumentToDwgModern(doc, {
      version: 'AC1032',
      includeCompanionDxf: true,
      companionDxfVersion: 'AC1032',
    });
    expect(fallbackRes.actualVersion).toBe('AC1015');
    expect(fallbackRes.encoderBackend).toBe('pure-ts-ac1015');
    expect(fallbackRes.companionDxfVersion).toBe('AC1032');
    expect(fallbackRes.warnings.length).toBeGreaterThan(0);

    // Layout viewports (MVIEW): kept as Desk2D data in the R2000 file (restored on reopen), with a specific warning.
    const withVp = {
      ...doc,
      layouts: doc.layouts.map((l, i) =>
        i === 0 ? { ...l, viewports: [{ id: 'vp1', x: 20, y: 20, width: 200, height: 150, camera: doc.camera, scale: 0, locked: false, frozenLayers: [] }] } : l,
      ),
    };
    const vpRes = await exportDocumentToDwgModern(withVp, { version: 'AC1032' });
    expect(vpRes.actualVersion).toBe('AC1015');
    expect(vpRes.encoderBackend).toBe('pure-ts-ac1015');
    expect(vpRes.warnings.join(' ')).toMatch(/1 layout viewport\(s\) are kept for reopening in Desk2D/);
    const vpBack = await parseDwg(vpRes.bytes, 'vp.dwg');
    expect(vpBack.doc.layouts.find((l) => l.name === withVp.layouts[0].name)?.viewports).toEqual([
      expect.objectContaining({ id: 'vp1', x: 20, y: 20, width: 200, height: 150 }),
    ]);

    // Danish layout name (stored escaped in the file) + a viewport whose frozen-layer list is too big for XDATA.
    const vpBase = withVp.layouts[0].viewports![0];
    const danish = {
      ...withVp,
      layouts: withVp.layouts.map((l, i) =>
        i === 0
          ? { ...l, name: 'Plan Øst', viewports: [{ ...vpBase, id: 'big', frozenLayers: Array.from({ length: 900 }, (_, k) => `LAYER_WITH_A_LONG_NAME_${k}`) }] }
          : l,
      ),
    };
    const dRes = await exportDocumentToDwgModern(danish, { version: 'AC1032' });
    expect(dRes.warnings.join(' ')).toMatch(/1 layout viewport\(s\) are kept .*1 without their frozen-layer lists/);
    const dBack = await parseDwg(dRes.bytes, 'dk.dwg');
    expect(dBack.doc.layouts.find((l) => l.name === 'Plan Øst')?.viewports).toEqual([
      expect.objectContaining({ id: 'big', frozenLayers: [] }),
    ]);

    // With native encoder bridge: requires REAL GNU LibreDWG WASM readback + geometry/extents verification (using real public corpus DWGs!)
    const fsModName = 'node:fs';
    const fsMod = (await import(/* @vite-ignore */ fsModName)) as { readFileSync: (p: string) => Uint8Array };
    const realAc1024 = new Uint8Array(fsMod.readFileSync('test-lab/corpus/public/dwg/r2010-ac1024-example.dwg'));
    const parsedReal = await parseDwg(realAc1024, 'r2010-ac1024-example.dwg');
    const nativeRes = await exportDocumentToDwgModern(parsedReal.doc, {
      version: 'AC1024',
      nativeEncoder: async () => realAc1024,
    });
    expect(nativeRes.warnings).toEqual([]);
    expect(nativeRes.actualVersion).toBe('AC1024');
    expect(nativeRes.encoderBackend).toBe('native-dxf2dwg');

    // Native encoder returning mismatched real DWG version (AC1024 when AC1032 requested) for matching geometry reports honest actualVersion + warning
    const mismatchRes = await exportDocumentToDwgModern(parsedReal.doc, {
      version: 'AC1032',
      nativeEncoder: async () => realAc1024,
    });
    expect(mismatchRes.actualVersion).toBe('AC1024');
    expect(mismatchRes.encoderBackend).toBe('native-dxf2dwg');
    expect(mismatchRes.warnings.some((w) => w.includes('AC1024'))).toBe(true);

    // Sol R6 P1-1: Native encoder returning an UNRELATED valid DWG (100 entities when input has 1 line) MUST be rejected back to AC1004!
    const wrongDrawingRes = await exportDocumentToDwgModern(doc, {
      version: 'AC1024',
      nativeEncoder: async () => realAc1024,
    });
    expect(wrongDrawingRes.actualVersion).toBe('AC1015');
    expect(wrongDrawingRes.encoderBackend).toBe('pure-ts-ac1015');
    expect(wrongDrawingRes.warnings.some((w) => /mismatch|verification/i.test(w))).toBe(true);

    // Sol R7 P1: Shortening ONE interior line (keeping identical entity count & outer document bbox!) MUST reject returning stale unmodified realAc1024!
    const shortenedDoc = {
      ...parsedReal.doc,
      entities: parsedReal.doc.entities.map((ent, idx) => {
        const firstLineIdx = parsedReal.doc.entities.findIndex((e) => e.type === 'line');
        if (idx === firstLineIdx && ent.type === 'line') {
          return {
            ...ent,
            p2: { x: (ent.p1.x + ent.p2.x) / 2, y: (ent.p1.y + ent.p2.y) / 2 },
          };
        }
        return ent;
      }),
    };
    const staleLineRes = await exportDocumentToDwgModern(shortenedDoc, {
      version: 'AC1024',
      nativeEncoder: async () => realAc1024,
    });
    expect(staleLineRes.actualVersion).toBe('AC1015');
    expect(staleLineRes.encoderBackend).toBe('pure-ts-ac1015');
    expect(staleLineRes.warnings.some((w) => /per-entity geometry mismatch/i.test(w))).toBe(true);

    // Sol R7 P1: Missing paper-space entities when model-space entities ALSO exist MUST reject returning realAc1024!
    const withPaperDoc = {
      ...parsedReal.doc,
      layouts: parsedReal.doc.layouts.map((lay, idx) =>
        idx === 0
          ? {
              ...lay,
              paperEntities: [
                ...(lay.paperEntities ?? []),
                {
                  ...makeBaseProps(parsedReal.doc),
                  id: createId(),
                  type: 'line' as const,
                  p1: pt(5, 5),
                  p2: pt(55, 5),
                },
              ],
            }
          : lay,
      ),
    };
    const missingPaperRes = await exportDocumentToDwgModern(withPaperDoc, {
      version: 'AC1024',
      nativeEncoder: async () => realAc1024,
    });
    expect(missingPaperRes.actualVersion).toBe('AC1015');
    expect(missingPaperRes.encoderBackend).toBe('pure-ts-ac1015');
    expect(missingPaperRes.warnings.some((w) => /paper-space/i.test(w))).toBe(true);

    // Sol R8 P1: Toggling a polyline's open/closed topology (same bounding box!) MUST reject returning stale unmodified realAc1024!
    const firstPolyIdx = parsedReal.doc.entities.findIndex((e) => e.type === 'polyline');
    expect(firstPolyIdx).toBeGreaterThanOrEqual(0);
    const toggledPolyDoc = {
      ...parsedReal.doc,
      entities: parsedReal.doc.entities.map((ent, idx) =>
        idx === firstPolyIdx && ent.type === 'polyline' ? { ...ent, closed: !ent.closed } : ent,
      ),
    };
    const stalePolyRes = await exportDocumentToDwgModern(toggledPolyDoc, {
      version: 'AC1024',
      nativeEncoder: async () => realAc1024,
    });
    expect(stalePolyRes.actualVersion).toBe('AC1015');
    expect(stalePolyRes.encoderBackend).toBe('pure-ts-ac1015');

    // Sol R8 P1: Removing ONE source line (99 expected vs 100 decoded extra entity!) MUST reject returning stale unmodified realAc1024!
    const firstLineIdx2 = parsedReal.doc.entities.findIndex((e) => e.type === 'line');
    const removedLineDoc = {
      ...parsedReal.doc,
      entities: parsedReal.doc.entities.filter((_, idx) => idx !== firstLineIdx2),
    };
    const extraEntityRes = await exportDocumentToDwgModern(removedLineDoc, {
      version: 'AC1024',
      nativeEncoder: async () => realAc1024,
    });
    expect(extraEntityRes.actualVersion).toBe('AC1015');
    expect(extraEntityRes.encoderBackend).toBe('pure-ts-ac1015');
    expect(extraEntityRes.warnings.some((w) => /count mismatch/i.test(w))).toBe(true);

    // Sol R8 P1: Moving a paper-space entity from Layout1 to Layout2 MUST be rejected by per-layout verification!
    const sheetLine = {
      ...makeBaseProps(parsedReal.doc),
      id: createId(),
      type: 'line' as const,
      p1: pt(10, 10),
      p2: pt(50, 10),
    };
    const lay1Template = parsedReal.doc.layouts[0];
    const docOnLayout1 = {
      ...parsedReal.doc,
      layouts: [
        { ...lay1Template, id: 'lay1', name: 'Layout1', paperEntities: [sheetLine] },
        { ...lay1Template, id: 'lay2', name: 'Layout2', paperEntities: [] },
      ],
    };
    const docOnLayout2 = {
      ...parsedReal.doc,
      layouts: [
        { ...lay1Template, id: 'lay1', name: 'Layout1', paperEntities: [] },
        { ...lay1Template, id: 'lay2', name: 'Layout2', paperEntities: [sheetLine] },
      ],
    };
    const spyWrongSheet = vi.spyOn(dwgReader, 'parseDwg').mockResolvedValueOnce({
      doc: docOnLayout2,
      version: 'AC1024',
      unknownEntityCount: 0,
    });
    try {
      const wrongSheetRes = await exportDocumentToDwgModern(docOnLayout1, {
        version: 'AC1024',
        nativeEncoder: async () => realAc1024,
      });
      expect(wrongSheetRes.actualVersion).toBe('AC1015');
      expect(wrongSheetRes.encoderBackend).toBe('pure-ts-ac1015');
      expect(wrongSheetRes.warnings.some((w) => /paper-space layout/i.test(w))).toBe(true);
    } finally {
      spyWrongSheet.mockRestore();
    }

    // Sol R9 P1-1: Flipping a non-circular ellipse's rotation (identical AABB!) MUST reject returning stale unmodified realAc1024!
    const ellIdx = parsedReal.doc.entities.findIndex((e) => e.type === 'ellipse' && Math.abs(e.rx - e.ry) > 1e-2);
    expect(ellIdx).toBeGreaterThanOrEqual(0);
    const flippedEllDoc = {
      ...parsedReal.doc,
      entities: parsedReal.doc.entities.map((ent, idx) =>
        idx === ellIdx && ent.type === 'ellipse'
          ? { ...ent, rotation: -(ent.rotation ?? 0) + (Math.abs(ent.rotation ?? 0) < 0.05 ? Math.PI / 3 : 0) }
          : ent,
      ),
    };
    const staleEllRes = await exportDocumentToDwgModern(flippedEllDoc, {
      version: 'AC1024',
      nativeEncoder: async () => realAc1024,
    });
    expect(staleEllRes.actualVersion).toBe('AC1015');
    expect(staleEllRes.encoderBackend).toBe('pure-ts-ac1015');

    // Sol R9 P1-1: Rotating an XLINE 90° around its origin MUST reject returning stale unmodified realAc1024!
    const xlineIdx = parsedReal.doc.entities.findIndex((e) => e.type === 'xline');
    expect(xlineIdx).toBeGreaterThanOrEqual(0);
    const rotXlineDoc = {
      ...parsedReal.doc,
      entities: parsedReal.doc.entities.map((ent, idx) =>
        idx === xlineIdx && ent.type === 'xline'
          ? { ...ent, dir: { x: -ent.dir.y, y: ent.dir.x } }
          : ent,
      ),
    };
    const staleXlineRes = await exportDocumentToDwgModern(rotXlineDoc, {
      version: 'AC1024',
      nativeEncoder: async () => realAc1024,
    });
    expect(staleXlineRes.actualVersion).toBe('AC1015');
    expect(staleXlineRes.encoderBackend).toBe('pure-ts-ac1015');

    // Sol R9 P1-2: Removing an interior entity from a referenced block definition (keeping identical INSERT bboxes!) MUST be caught by block-definition parity!
    const refBlkNames = new Set(
      parsedReal.doc.entities
        .filter((e): e is Extract<typeof e, { type: 'insert' }> => e.type === 'insert')
        .map((e) => e.blockName),
    );
    const refBlk =
      Object.values(parsedReal.doc.blocks).find((b) => b.name.toUpperCase() === 'CIRKLO_PUNKTOJ') ??
      Object.values(parsedReal.doc.blocks).find((b) => refBlkNames.has(b.name) && b.entities.length >= 3);
    expect(refBlk).toBeDefined();
    if (refBlk) {
      // Remove an interior entity (one whose removal leaves the block's overall AABB unchanged) to isolate block-definition parity!
      const fullBlkDoc = { ...parsedReal.doc };
      const origInsert = parsedReal.doc.entities.find((e) => e.type === 'insert' && e.blockName === refBlk.name)!;
      const origInsBb = entityBBox(origInsert, fullBlkDoc);
      let dropIdx = 0;
      for (let k = 0; k < refBlk.entities.length; k++) {
        const candDoc = {
          ...parsedReal.doc,
          blocks: {
            ...parsedReal.doc.blocks,
            [refBlk.name]: { ...refBlk, entities: refBlk.entities.filter((_, j) => j !== k) },
          },
        };
        const candBb = entityBBox(origInsert, candDoc);
        if (
          Math.abs(candBb.minX - origInsBb.minX) < 1e-6 &&
          Math.abs(candBb.maxX - origInsBb.maxX) < 1e-6 &&
          Math.abs(candBb.minY - origInsBb.minY) < 1e-6 &&
          Math.abs(candBb.maxY - origInsBb.maxY) < 1e-6
        ) {
          dropIdx = k;
          break;
        }
      }
      const trimmedBlockDoc = {
        ...parsedReal.doc,
        blocks: {
          ...parsedReal.doc.blocks,
          [refBlk.name]: { ...refBlk, entities: refBlk.entities.filter((_, j) => j !== dropIdx) },
        },
      };
      const staleBlkRes = await exportDocumentToDwgModern(trimmedBlockDoc, {
        version: 'AC1024',
        nativeEncoder: async () => realAc1024,
      });
      expect(staleBlkRes.actualVersion).toBe('AC1015');
      expect(staleBlkRes.encoderBackend).toBe('pure-ts-ac1015');
      expect(staleBlkRes.warnings.some((w) => /block/i.test(w))).toBe(true);
    }

    // Fabricated 512-byte buffer with non-zero bytes in header/body MUST be rejected by real LibreDWG readback!
    const fake512 = new Uint8Array(512);
    fake512.set([0x41, 0x43, 0x31, 0x30, 0x33, 0x32], 0);
    for (let i = 0x80; i < 0xec; i++) fake512[i] = (i * 37) & 0xff || 1;
    for (let i = 0x100; i < 0x140; i++) fake512[i] = (i * 17) & 0xff || 1;
    const fakeRes = await exportDocumentToDwgModern(doc, {
      version: 'AC1032',
      nativeEncoder: async () => fake512,
    });
    expect(fakeRes.actualVersion).toBe('AC1015');
    expect(fakeRes.encoderBackend).toBe('pure-ts-ac1015');

    // Native encoder returning truncated (< 64 bytes) buffer must fall back safely!
    const tinyBad = new Uint8Array([0x41, 0x43, 0x31, 0x30, 0x33, 0x32, 0x00, 0x01]);
    const truncRes = await exportDocumentToDwgModern(doc, {
      version: 'AC1032',
      nativeEncoder: async () => tinyBad,
    });
    expect(truncRes.actualVersion).toBe('AC1015');
    expect(truncRes.encoderBackend).toBe('pure-ts-ac1015');
  });

  it('GAP-13: generates Fanuc/LinuxCNC post-processor G-code with G41/G40, G83 peck drilling, and simulates 2D toolpath', () => {
    const doc = createBlankDocument('CamBracket', 'mm');
    const base = makeBaseProps(doc);
    doc.entities.push(
      { ...base, id: createId(), type: 'polyline', closed: true, vertices: [pt(0, 0), pt(80, 0), pt(80, 50), pt(0, 50)] },
      { ...base, id: createId(), type: 'point', position: pt(20, 25) },
      { ...base, id: createId(), type: 'circle', center: pt(60, 25), radius: 2.5 }, // 5mm hole matching 5mm drill!
    );

    expect(CAM_TOOL_LIBRARY.length).toBeGreaterThanOrEqual(6);
    const out = exportDocumentToGcode(doc, undefined, {
      cutDepth: 6,
      stepDown: 3,
      postProcessor: 'fanuc',
      toolNumber: 4,
      toolDiameter: 5,
      cutterComp: 'G41',
      drillCycle: 'G83',
      peckDepth: 2,
      coolant: true,
    });
    expect(out.error).toBeUndefined();
    expect(out.gcode).toContain('O1001');
    expect(out.gcode).toContain('T4 M6');
    expect(out.gcode).toContain('G98 G83');
    expect(out.gcode).toContain('G80');
    expect(out.gcode).toContain('G41 D4');
    expect(out.gcode).toContain('G40');
    expect(out.gcode).toContain('M8');
    expect(out.gcode).toContain('M9');
    expect(out.gcode).toContain('M30');

    const sim = simulateGcodeToolpath(out.gcode);
    expect(sim.drillCount).toBe(2);
    expect(sim.totalCutDistance).toBeGreaterThan(200);
    expect(sim.estimatedTimeSec).toBeGreaterThan(0);
  });

  it('GAP-14: generates parametric ISO/DIN fasteners and mathematically accurate DIN 867 involute spur gears', () => {
    const boltTop = buildStandardPartBlock({ kind: 'iso4017-bolt', size: 'M10', view: 'top' });
    expect(boltTop.name).toBe('ISO4017_M10_TOP');
    expect(boltTop.entities.length).toBeGreaterThanOrEqual(4);
    expect(boltTop.attDefs?.every((a) => a.invisible === true)).toBe(true);
    expect(boltTop.attDefs?.find((a) => a.tag === 'PART_NO')?.defaultValue).toBe('ISO4017-M10');
    const boltHex = boltTop.entities.find((e) => e.type === 'polyline');
    expect(boltHex?.type).toBe('polyline');
    if (boltHex?.type === 'polyline') {
      // ISO 4017 M10 width across flats s = 16 mm -> circumradius = 16 / sqrt(3)
      expect(Math.hypot(boltHex.vertices[0].x, boltHex.vertices[0].y)).toBeCloseTo(16 / Math.sqrt(3), 4);
    }

    const boltSide = buildStandardPartBlock({ kind: 'iso4017-bolt', size: 'M10', view: 'side', lengthMm: 40 });
    expect(boltSide.name).toBe('ISO4017_M10_L40_SIDE');

    // Parametric Symbol Library search helper covers M3–M24 sizes, views, and keywords cleanly
    const allParam = searchParametricStandardParts('');
    expect(allParam.items).toHaveLength(PARAMETRIC_STANDARD_PART_COUNT);
    const m10Search = searchParametricStandardParts('bolt m10');
    expect(m10Search.effectiveSize).toBe('M10');
    expect(m10Search.items[0]?.kind).toBe('iso4017-bolt');
    expect(m10Search.items[0]?.block.name).toBe('ISO4017_M10_TOP');
    const sideM16 = searchParametricStandardParts('side m16 nut');
    expect(sideM16.effectiveSize).toBe('M16');
    expect(sideM16.effectiveView).toBe('side');
    expect(sideM16.items).toHaveLength(1);
    expect(sideM16.items[0].block.name).toBe('ISO4032_M16_SIDE');
    expect(searchParametricStandardParts('washer').items.map((i) => i.kind)).toEqual(['iso7089-washer']);
    expect(searchParametricStandardParts('unbrako').items.map((i) => i.kind)).toEqual(['iso4762-shcs']);
    expect(searchParametricStandardParts('counterbore').items.map((i) => i.kind)).toEqual(['iso273-hole']);
    expect(searchParametricStandardParts('gear').items.map((i) => i.kind)).toEqual(['din867-gear']);
    expect(searchParametricStandardParts('sofa').items).toHaveLength(0);

    const gearVerts = buildInvoluteGearVertices(2, 20, 20); // m=2, z=20 -> rp=20, ra=22, rf=17.5
    const maxR = Math.max(...gearVerts.map((v) => Math.hypot(v.x, v.y)));
    const minR = Math.min(...gearVerts.map((v) => Math.hypot(v.x, v.y)));
    expect(maxR).toBeCloseTo(22, 2);
    expect(minR).toBeCloseTo(17.5, 2);

    const doc = createBlankDocument('GearBox', 'mm');
    const ins = insertStandardPartInDocument(doc, { kind: 'din867-gear', gearModule: 2, gearTeeth: 24, boreDiameter: 12, includeKeyway: true }, pt(50, 50));
    expect(ins.doc.blocks[ins.blockName]).toBeDefined();
    const placedGear = ins.doc.entities.find((e) => e.id === ins.insertId && e.type === 'insert');
    expect(placedGear).toBeDefined();
    expect(placedGear?.type === 'insert' && placedGear.attributes?.PART_NO).toBe('DIN867-M2-Z24');
  });

  it('GAP-15 & catalog hygiene: verifies cross-platform packaging config, POSIX launcher CSP, and command registration', () => {
    const tauri = JSON.parse(tauriConfRaw);
    expect(tauri.bundle.macOS.minimumSystemVersion).toBe('11.0');
    expect(tauri.bundle.icon).toContain('icons/icon.icns');
    expect(tauri.bundle.linux.deb.section).toBe('graphics');
    expect(tauri.app.security.csp).toContain("'wasm-unsafe-eval'");

    expect(posixLauncherRaw).toContain('127.0.0.1');
    expect(posixLauncherRaw).toContain('Content-Security-Policy');
    expect(posixLauncherRaw).toContain('realpathSync');
    expect(posixLauncherRaw).toContain('--smoke-test');

    const expectedCmds = [
      'IMAGETRACE',
      'TILEDPLOT',
      'IMPORTPOINTS',
      'LANGUAGE',
      'PDFATTACH',
      'PDFCLIP',
      'SHEETSET',
      'ISOPROJECT',
      'DATALINK',
      'STDPART',
      'GEAR',
    ];
    for (const c of expectedCmds) {
      expect(COMMAND_CATALOG.some((m) => m.name === c)).toBe(true);
    }
    const gearStart = startCommand('GEAR', createBlankDocument('G', 'mm'), new Set());
    expect(gearStart.dialogTab).toBe('stdpart:gear');
  });

  // ---- Round-1 Council Deep Regression & Adversarial Suite ----

  it('Council-A: DIN 5 dimetric 131° axis angle + analytical ellipse & spline projection (zero faceting)', () => {
    // DIN ISO 5456-3: X axis at +7° (scale 1.0), Y axis at +138° (scale 0.5), angle between X and Y = 131°!
    const px = applyProjectionPoint2D(pt(100, 0), pt(0, 0), 'dimetric');
    const py = applyProjectionPoint2D(pt(0, 100), pt(0, 0), 'dimetric');
    const lenX = Math.hypot(px.x, px.y);
    const lenY = Math.hypot(py.x, py.y);
    expect(lenX).toBeCloseTo(100, 4);
    expect(lenY).toBeCloseTo(50, 4);
    const cosAngle = (px.x * py.x + px.y * py.y) / (lenX * lenY);
    const angleDeg = (Math.acos(cosAngle) * 180) / Math.PI;
    expect(angleDeg).toBeCloseTo(131, 3);

    // Analytical ellipse projection keeps ellipse entity (never faceted)
    const projEl = projectEllipseToEllipse2D(pt(10, 20), 40, 20, Math.PI / 6, pt(0, 0), 'iso-top');
    expect(projEl.rx).toBeGreaterThan(projEl.ry);
    expect(projEl.ry).toBeGreaterThan(0);

    const doc = createBlankDocument('AffineProj', 'mm');
    const elId = createId();
    const spCvId = createId();
    const spFitId = createId();
    doc.entities.push(
      { ...makeBaseProps(doc), id: elId, type: 'ellipse', center: pt(0, 0), rx: 30, ry: 15, rotation: 0.3 },
      {
        ...makeBaseProps(doc),
        id: spCvId,
        type: 'spline',
        mode: 'cv',
        points: [pt(0, 0), pt(20, 40), pt(60, 10), pt(80, 50)],
        closed: false,
      },
      {
        ...makeBaseProps(doc),
        id: spFitId,
        type: 'spline',
        mode: 'fit',
        points: [pt(0, 0), pt(20, 40), pt(60, 10), pt(80, 50)],
        closed: false,
      },
    );
    const res = projectEntities2D(doc, [elId, spCvId, spFitId], { mode: 'iso-left', keepOriginal: false });
    expect(res.doc.entities.some((e) => e.type === 'ellipse')).toBe(true);
    // CV-mode NURBS stays exact spline; fit-mode Catmull-Rom is sampled before projection (polyline)
    expect(res.doc.entities.some((e) => e.type === 'spline')).toBe(true);
    expect(res.doc.entities.some((e) => e.type === 'polyline')).toBe(true);
    expect(res.skippedCount).toBe(0);

    // Opus P1-3: iso-left is non-mirrored (det > 0): +X goes right-down (-30°), +Y goes +90°
    const ilx = applyProjectionPoint2D(pt(100, 0), pt(0, 0), 'iso-left');
    const ily = applyProjectionPoint2D(pt(0, 100), pt(0, 0), 'iso-left');
    expect(ilx.x * ily.y - ilx.y * ily.x).toBeGreaterThan(0);
    expect(ilx.x).toBeGreaterThan(80);
    expect(ilx.y).toBeLessThan(-40);

    // Opus P2-2: cylinder mode subdivides straight polyline edges into curved vertices
    const cylDoc = createBlankDocument('CylPoly', 'mm');
    const plId = createId();
    cylDoc.entities.push({
      ...makeBaseProps(cylDoc),
      id: plId,
      type: 'polyline',
      closed: true,
      vertices: [pt(0, 0), pt(100, 0), pt(100, 50), pt(0, 50)],
    });
    const cylProj = projectEntities2D(cylDoc, [plId], { mode: 'cylinder', cylinderRadius: 80, keepOriginal: false });
    const wrapped = cylProj.doc.entities.find((e) => e.type === 'polyline');
    expect(wrapped?.type === 'polyline' && wrapped.vertices.length).toBeGreaterThan(16);
  });

  it('Council-B: PDF Underlay MIRROR keeps frame/content/clip aligned, matrix transform preserves local pages, and .f2d schema rejects corrupt underlays', () => {
    const doc = createBlankDocument('UnderlayTransform', 'mm');
    const page1Line = { ...makeBaseProps(doc), id: createId(), type: 'line' as const, p1: pt(10, 20), p2: pt(90, 20) };
    const created = createPdfUnderlayEntity(doc, {
      fileName: 'sheet.pdf',
      pages: [[page1Line], []],
      width: 100,
      height: 80,
      pageDimensions: [{ width: 100, height: 80 }, { width: 200, height: 150 }],
      position: pt(0, 0),
    });
    const clippedDoc = setPdfUnderlayClip(created.doc, created.entity.id, [pt(0, 0), pt(100, 0), pt(100, 80), pt(0, 80)]);
    const ent = clippedDoc.entities.find((e) => e.id === created.entity.id)!;
    expect(ent.type).toBe('pdfunderlay');

    // Mirror across the Y axis (x -> -x): content, frame, and clip must ALL land in x ∈ [-100, 0], y ∈ [0, 80]!
    const mirrored = mirrorEntity(ent, pt(0, 0), pt(0, 100));
    expect(mirrored.type).toBe('pdfunderlay');
    if (mirrored.type === 'pdfunderlay') {
      expect(mirrored.mirrored).toBe(true);
      const corners = getPdfUnderlayFrameCorners(mirrored);
      const minX = Math.min(...corners.map((c) => c.x));
      const maxX = Math.max(...corners.map((c) => c.x));
      const minY = Math.min(...corners.map((c) => c.y));
      const maxY = Math.max(...corners.map((c) => c.y));
      expect(minX).toBeCloseTo(-100, 3);
      expect(maxX).toBeCloseTo(0, 3);
      expect(minY).toBeCloseTo(0, 3);
      expect(maxY).toBeCloseTo(80, 3);

      const clippedWorld = getPdfUnderlayWorldEntities(mirrored, true, clippedDoc);
      expect(clippedWorld.length).toBe(1);
      const wLine = clippedWorld[0].entity;
      expect(wLine.type === 'line' && wLine.p1.x).toBeCloseTo(-10, 3);
      expect(wLine.type === 'line' && wLine.p1.y).toBeCloseTo(20, 3);
    }

    // transformEntityByMatrix (similarity transform) keeps local pages & updates position/rotation/scale (no origin reset!)
    const moved = transformEntityByMatrix(ent, matTranslate(250, 120));
    expect(moved.type === 'pdfunderlay' && moved.position.x).toBeCloseTo(250, 4);
    expect(moved.type === 'pdfunderlay' && moved.position.y).toBeCloseTo(120, 4);
    const rotated = transformEntityByMatrix(ent, matRotate(Math.PI / 2));
    expect(rotated.type === 'pdfunderlay' && Math.abs(rotated.rotation - Math.PI / 2)).toBeLessThan(1e-6);

    // Page switch updates width/height from per-page pageDimensions
    const p2Doc = setPdfUnderlayPage(clippedDoc, created.entity.id, 2);
    const p2Ent = p2Doc.entities.find((e) => e.id === created.entity.id)!;
    expect(p2Ent.type === 'pdfunderlay' && p2Ent.width === 200 && p2Ent.height === 150).toBe(true);

    // PowerTrim excludes pdfunderlay from default cutting edges
    const trimDoc = createBlankDocument('TrimNoUnderlay', 'mm');
    const ul = createPdfUnderlayEntity(trimDoc, {
      fileName: 'bg.pdf',
      pages: [[{ ...makeBaseProps(trimDoc), id: createId(), type: 'line', p1: pt(50, -10), p2: pt(50, 110) }]],
      width: 100,
      height: 100,
    });
    const hostLineId = createId();
    ul.doc.entities.push({ ...makeBaseProps(ul.doc), id: hostLineId, type: 'line', p1: pt(0, 50), p2: pt(100, 50) });
    const ptRes = powerTrimAlongStroke(ul.doc, [pt(80, 30), pt(80, 70)]);
    expect(ptRes.modifiedCount).toBe(0);

    // .f2d schema rejects corrupted pdfunderlay pageNumber > pageCount
    const rawJson = JSON.parse(serializeProject(clippedDoc));
    const badUl = rawJson.document.entities.find((x: { type: string }) => x.type === 'pdfunderlay');
    badUl.pageNumber = 99;
    expect(() => deserializeProject(JSON.stringify(rawJson))).toThrow();
  });

  it('Council-C: Standard Parts use parameter-complete non-overwriting block names, DIN 6885-1 keyways, root clearance, reuse & inch unit scaling', () => {
    const g1 = buildStandardPartBlock({ kind: 'din867-gear', gearModule: 3, gearTeeth: 24, pressureAngleDeg: 20, boreDiameter: 30, includeKeyway: true });
    const g2 = buildStandardPartBlock({ kind: 'din867-gear', gearModule: 3, gearTeeth: 24, pressureAngleDeg: 14.5, boreDiameter: 30, includeKeyway: true });
    expect(g1.name).not.toBe(g2.name);
    expect(g1.name).toContain('PA20');
    expect(g2.name).toContain('PA14p5');

    // Verify DIN 6885-1 keyway for bore=30mm on m=3, z=24 (rf=32.25mm -> plenty of rim clearance; b=8mm, t2=3.3mm -> top Y = 18.3mm)
    const boreKeyPoly = g1.entities.find((e) => e.type === 'polyline' && e.closed && e.vertices.length === 31);
    expect(boreKeyPoly).toBeDefined();
    if (boreKeyPoly && boreKeyPoly.type === 'polyline') {
      const topY = Math.max(...boreKeyPoly.vertices.map((v) => v.y));
      const keyTopVerts = boreKeyPoly.vertices.filter((v) => Math.abs(v.y - topY) < 1e-4);
      const width = Math.max(...keyTopVerts.map((v) => v.x)) - Math.min(...keyTopVerts.map((v) => v.x));
      expect(width).toBeCloseTo(8, 2);
      expect(topY).toBeCloseTo(18.3, 2);
    }

    // Opus P2-5: Keyway must NEVER cut past tooth root radius rf (m=2, z=20 -> rf=17.5mm, requested bore=32mm!)
    const tightGear = buildStandardPartBlock({ kind: 'din867-gear', gearModule: 2, gearTeeth: 20, boreDiameter: 32, includeKeyway: true });
    const tightBore = tightGear.entities.find((e) => e.type === 'polyline' && e.closed && e.vertices.length === 31);
    if (tightBore && tightBore.type === 'polyline') {
      const maxKeyY = Math.max(...tightBore.vertices.map((v) => v.y));
      expect(maxKeyY).toBeLessThan(17.5);
    }

    // Never silently overwrite an existing block with different content — and reuse _2 on repeated inserts!
    let doc = createBlankDocument('NoOverwrite', 'in');
    doc.blocks[g1.name] = { name: g1.name, basePoint: pt(0, 0), entities: [] };
    const ins = insertStandardPartInDocument(
      doc,
      { kind: 'din867-gear', gearModule: 3, gearTeeth: 24, pressureAngleDeg: 20, boreDiameter: 30, includeKeyway: true },
      pt(0, 0),
    );
    expect(ins.blockName).toBe(`${g1.name}_2`);
    expect(ins.doc.blocks[g1.name].entities).toHaveLength(0);
    const ins2 = insertStandardPartInDocument(
      ins.doc,
      { kind: 'din867-gear', gearModule: 3, gearTeeth: 24, pressureAngleDeg: 20, boreDiameter: 30, includeKeyway: true },
      pt(10, 0),
    );
    expect(ins2.blockName).toBe(`${g1.name}_2`);
    // Inch drawing scales mm geometry by 1 / 25.4
    const insEnt = ins.doc.entities.find((e) => e.id === ins.insertId);
    expect(insEnt?.type === 'insert' && insEnt.scaleX).toBeCloseTo(1 / 25.4, 5);
  });

  it('Council-D: CAM Fanuc decimals/parens, Grbl/Marlin capability gating, G41 winding + lead-in, and G2/G3 arc simulation', () => {
    const doc = createBlankDocument('CamStrict', 'mm');
    const base = makeBaseProps(doc);
    // Deliberately CW loop to verify G41 normalizes winding + adds non-zero lead-in
    doc.entities.push(
      { ...base, id: createId(), type: 'polyline', closed: true, vertices: [pt(0, 0), pt(0, 40), pt(60, 40), pt(60, 0)] },
      { ...base, id: createId(), type: 'point', position: pt(30, 20) },
    );

    const fanuc = exportDocumentToGcode(doc, undefined, {
      postProcessor: 'fanuc',
      cutDepth: 6,
      stepDown: 3,
      toolDiameter: 6,
      cutterComp: 'G41',
      drillCycle: 'G83',
      peckDepth: 2,
    });
    // Fanuc must NEVER contain semicolon comments, and integer coordinates must have trailing decimals!
    expect(fanuc.gcode).not.toContain(';');
    expect(fanuc.gcode).toMatch(/X-?\d+\.\d*/);
    expect(fanuc.gcode).toContain('G41 D1');
    expect(fanuc.gcode).toContain('G98 G83');

    // Grbl does NOT support G41/G42 or canned G81/G83 -> must gate cleanly & expand peck moves!
    const grbl = exportDocumentToGcode(doc, undefined, {
      postProcessor: 'grbl',
      cutDepth: 6,
      stepDown: 3,
      toolDiameter: 6,
      cutterComp: 'G41',
      drillCycle: 'G83',
      peckDepth: 2,
    });
    const grblCodeOnly = grbl.gcode
      .split(/\r?\n/)
      .map((l) => l.replace(/;.*$/, '').trim())
      .filter(Boolean)
      .join('\n');
    expect(grblCodeOnly).not.toMatch(/\bG4[12]\b/);
    expect(grblCodeOnly).not.toMatch(/\bG8[13]\b/);
    expect(grbl.gcode).toContain('WARNING: GRBL does not support G41');

    // G2/G3 I/J and R arc simulator accuracy: plunge 5->-2 (7mm) + CW top semicircle + CW bottom semicircle (2*pi*10 = 62.8319)
    const arcSim = simulateGcodeToolpath('G21 G90\nG0 X0 Y0 Z5\nG1 Z-2 F200\nG2 X20 Y0 I10 J0 F300\nG2 X0 Y0 R10 F300\nM30');
    expect(arcSim.totalCutDistance).toBeCloseTo(7 + 2 * Math.PI * 10, 1);
    expect(arcSim.bbox.maxY).toBeCloseTo(10, 1);
    expect(arcSim.bbox.minY).toBeCloseTo(-10, 1);
  });

  it('Council-E: CTB/STB 0% screening + pmzlibcodec checksum rejection, XLSX self-closing cell + CRC rejection, CSV quotes, PNEZD, Rich MTEXT O(n) & SheetSet validation', () => {
    // 1. CTB preserves 0% screening and rejects corrupted Adler-32 envelope
    const ctb0 = serializeCtbFile([
      { aci: 2, sourceColor: '#ffff00', outputColor: '#000000', lineweightMm: 0.25, screening: 0, grayscale: false },
    ]);
    expect(bytesToLatin1(ctb0.subarray(0, 48))).toContain('pmzlibcodec');
    const parsed0 = parseAutoCadPlotStyleFile(ctb0, 'zero.ctb');
    const pen2 = parsed0.ctbTable.find((p) => p.aci === 2);
    expect(pen2?.screening).toBe(0);
    expect(pen2?.lineweightMm).toBeCloseTo(0.25, 2);
    const corruptedCtb = new Uint8Array(ctb0);
    corruptedCtb[corruptedCtb.length - 1] ^= 0xff;
    expect(() => parseAutoCadPlotStyleFile(corruptedCtb, 'corrupt.ctb')).toThrow();

    // 2. XLSX self-closing empty cell <c r="A1"/> followed by <c r="B1"><v>42</v></c> + missing sheet warning + CRC rejection
    const selfClosingXlsx = createZipArchive([
      { name: 'xl/workbook.xml', data: '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Main" sheetId="1" r:id="rId1"/></sheets></workbook>' },
      { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>' },
      { name: 'xl/worksheets/sheet1.xml', data: '<worksheet><sheetData><row r="1"><c r="A1"/><c r="B1"><v>42</v></c></row></sheetData></worksheet>' },
    ]);
    const scParsed = parseXlsxWorkbook(selfClosingXlsx);
    expect(scParsed.rows).toEqual([['', '42']]);
    const scMissing = parseXlsxWorkbook(selfClosingXlsx, 'DoesNotExist');
    expect(scMissing.rows).toHaveLength(0);
    expect(scMissing.warnings.some((w) => w.includes('DoesNotExist'))).toBe(true);

    const corruptZip = new Uint8Array(selfClosingXlsx);
    // Flip a byte inside the first entry payload to break CRC-32
    corruptZip[45] ^= 0x55;
    const corruptParsed = parseXlsxWorkbook(corruptZip);
    expect(corruptParsed.rows).toHaveLength(0);
    expect(corruptParsed.warnings.length).toBeGreaterThan(0);

    // 3. CSV preserves quoted leading/trailing spaces and flags unterminated quotes
    const csvRes = parseDelimitedTable('"  A  ","B"\n"1","2"');
    expect(csvRes.rows[0][0]).toBe('  A  ');
    const badCsv = parseDelimitedTable('"unterminated,cell');
    expect(badCsv.warnings.length).toBeGreaterThan(0);

    // 4. PNEZD maps Northing -> Y and Easting -> X, and skips non-finite scaled values
    const pnezd = parseAsciiPoints('P,N,E,Z,D\n101,5000.5,2000.25,12.3,BM1', { format: 'pnezd' });
    expect(pnezd.points[0].x).toBeCloseTo(2000.25, 4);
    expect(pnezd.points[0].y).toBeCloseTo(5000.5, 4);
    expect(pnezd.points[0].z).toBeCloseTo(12.3, 4);
    const overflowPts = parseAsciiPoints('1e10,2', { scale: 1e305 });
    expect(overflowPts.points).toHaveLength(0);
    expect(overflowPts.warnings.length).toBeGreaterThan(0);

    // 5. Rich MTEXT O(n) pathological malformed input stays fast, supports \c BGR true-color, and monochrome SVG suppresses \C
    const t0 = cpuNow();
    const malformed = '\\f'.repeat(20_000);
    const parsedBad = parseRichMText(malformed);
    expect(parsedBad.length).toBeGreaterThan(0);
    expect(cpuNow() - t0).toBeLessThan(250);

    const bgrLines = parseRichMText('\\c255;PureRed');
    expect(bgrLines[0].spans[0].color).toBe('#ff0000');
    const monoDoc = createBlankDocument('MonoSvg', 'mm');
    monoDoc.entities.push({
      ...makeBaseProps(monoDoc),
      id: createId(),
      type: 'mtext',
      position: pt(0, 0),
      text: '\\C1;RedText',
      height: 5,
      width: 60,
      rotation: 0,
      lineSpacing: 1.35,
    });
    const monoSvg = exportDocumentToSvg(monoDoc, { monochrome: true });
    expect(monoSvg).not.toContain('#ef4444');
    expect(entityBBox(monoDoc.entities[0], monoDoc).maxX).toBeGreaterThan(0);

    // 6. SheetSet strict schema validation + removeSheetSetEntry + missing layout error
    expect(() => parseSheetSet(JSON.stringify({ format: 'desk2d-sheetset', version: 2, name: 'Bad', sheets: [] }))).toThrow();
    const d1 = createBlankDocument('S1', 'mm');
    const ssm = createSheetSetProject('Set', [{ fileName: 'S1.f2d', doc: d1 }]);
    const initialCount = ssm.sheets.length;
    const afterRemove = removeSheetSetEntry(ssm, ssm.sheets[0].id);
    expect(afterRemove.sheets).toHaveLength(initialCount - 1);

    const badLayoutSsm = createSheetSetProject('BadLay', [{ fileName: 'S1.f2d', doc: d1 }]);
    badLayoutSsm.sheets[0].layoutId = 'nonexistent-layout-id';
    expect(() => publishSheetSetToPdf(badLayoutSsm)).toThrow();
  });

  it('Council-F: ImageTracer half-pixel alignment + clipPolygon clipping and Tiled PDF per-tile BBox culling', () => {
    const w = 10;
    const h = 10;
    const rgba = new Uint8ClampedArray(w * h * 4);
    rgba.fill(255);
    // Two dark squares: left (x=1..3, y=3..6) and right (x=6..8, y=3..6)
    for (let y = 3; y <= 6; y++) {
      for (const x of [1, 2, 3, 6, 7, 8]) {
        const off = (y * w + x) * 4;
        rgba[off] = 0; rgba[off + 1] = 0; rgba[off + 2] = 0; rgba[off + 3] = 255;
      }
    }
    const doc = createBlankDocument('ClipTrace', 'mm');
    const imgEnt = {
      ...makeBaseProps(doc),
      id: createId(),
      type: 'image' as const,
      position: pt(0, 0),
      width: 100,
      height: 100,
      rotation: 0,
      opacity: 1,
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      name: 'two.png',
      // Clip to left half [0..50] x [0..100] so only left square survives!
      clipPolygon: [pt(0, 0), pt(50, 0), pt(50, 100), pt(0, 100)],
    };
    doc.entities.push(imgEnt);
    const traced = traceImageUnderlayEntity(doc, imgEnt, { width: w, height: h, rgba }, { threshold: 128, despeckle: false });
    expect(traced.contourCount).toBe(1);
    const first = traced.createdEntities[0];
    if (first.type === 'polyline') {
      for (const v of first.vertices) {
        expect(v.x).toBeLessThanOrEqual(50.1);
      }
    }

    // Tiled PDF per-tile culling: put a unique text entity only in tile (0,0) and verify far tiles don't repeat it!
    const tileDoc = createBlankDocument('TileCull', 'mm');
    tileDoc.entities.push(
      { ...makeBaseProps(tileDoc), id: createId(), type: 'line', p1: pt(0, 0), p2: pt(600, 0) },
      { ...makeBaseProps(tileDoc), id: createId(), type: 'text', position: pt(20, 20), text: 'UNIQUE_CORNER_TAG', height: 5, rotation: 0, align: 'left' },
    );
    const tiledPdf = bytesToLatin1(exportTiledPdf(tileDoc, { paperSize: 'A4', orientation: 'landscape', scale: 1, overlapMm: 5 }));
    const matches = tiledPdf.match(/UNIQUE_CORNER_TAG/g) ?? [];
    expect(matches.length).toBe(1);
  });

  it('Council-R2: verifies all Round-2 P1/P2 fixes (zero-clone underlay, valid PDF /ID, non-uniform matrix, ezdxf CTB/STB, self-closing XLSX row, CSV empty rows & 5000 cap, headerless PNEZD, zlib CINFO/trailing, Rich MTEXT \\H & \\C7)', () => {
    // 1. Opus P1-1 + P2-3 + P2-6: cloneEntity shares pdfunderlay.pages by reference; non-uniform+rotated transform keeps frame/content aligned; line beats underlay in pickBestEntity
    const ulDoc = createBlankDocument('UlR2', 'mm');
    const ulCreated = createPdfUnderlayEntity(ulDoc, {
      fileName: 'big.pdf',
      pages: [[{ ...makeBaseProps(ulDoc), id: createId(), type: 'line', p1: pt(0, 0), p2: pt(100, 50) }]],
      width: 100,
      height: 50,
    });
    const ulOrig = ulCreated.entity;
    const ulCloned = cloneEntity(ulOrig);
    expect(ulCloned.type === 'pdfunderlay' && ulCloned.pages === ulOrig.pages).toBe(true);

    // Non-uniform scale (sx=2, sy=1) composed with 30° rotation
    const rad30 = Math.PI / 6;
    const mNonUnif = { a: 2 * Math.cos(rad30), b: 2 * Math.sin(rad30), c: -Math.sin(rad30), d: Math.cos(rad30), e: 10, f: 20 };
    const baked = transformEntityByMatrix(ulOrig, mNonUnif);
    expect(baked.type).toBe('pdfunderlay');
    if (baked.type === 'pdfunderlay') {
      const bb = entityBBox(baked, ulCreated.doc);
      const worldCh = getPdfUnderlayWorldEntities(baked, false, ulCreated.doc);
      expect(worldCh).toHaveLength(1);
      const chBb = worldCh[0].bbox;
      expect(chBb.minX).toBeGreaterThanOrEqual(bb.minX - 1e-4);
      expect(chBb.maxX).toBeLessThanOrEqual(bb.maxX + 1e-4);
      expect(chBb.minY).toBeGreaterThanOrEqual(bb.minY - 1e-4);
      expect(chBb.maxY).toBeLessThanOrEqual(bb.maxY + 1e-4);
    }

    // Line inside underlay bbox beats underlay in pickBestEntity
    const topLine = { ...makeBaseProps(ulCreated.doc), id: 'top_line', type: 'line' as const, p1: pt(10, 25), p2: pt(90, 25) };
    const pickDoc = { ...ulCreated.doc, entities: [...ulCreated.doc.entities, topLine] };
    const picked = pickBestEntity(pickDoc, pt(50, 26), 3);
    expect(picked?.id).toBe('top_line');

    // 2. Opus P1-2: PDF deterministic /ID is ALWAYS 32 uppercase hex chars (never negative `-`) across 40 titles!
    for (let i = 0; i < 40; i++) {
      const idDoc = createBlankDocument(`Title_${i}_DeterministicCheck`, 'mm');
      idDoc.entities.push({ ...makeBaseProps(idDoc), id: createId(), type: 'line', p1: pt(0, 0), p2: pt(10 + i, 5) });
      const pdfStr = bytesToLatin1(exportMultiLayoutPdf(idDoc, undefined, { pdfA: true, title: `Doc_${i}` }));
      expect(pdfStr).toMatch(/\/ID \[<[0-9A-F]{32}> <[0-9A-F]{32}>\]/);
    }

    // 3. Opus P2-4: CAM skips G41 on open path & Marlin omits G94
    const openCamDoc = createBlankDocument('OpenCam', 'mm');
    openCamDoc.entities.push({ ...makeBaseProps(openCamDoc), id: createId(), type: 'line', p1: pt(0, 0), p2: pt(50, 0) });
    const openFanuc = exportDocumentToGcode(openCamDoc, undefined, { postProcessor: 'fanuc', cutterComp: 'G41', toolDiameter: 6, cutDepth: 3, stepDown: 3 });
    const openCodeOnly = openFanuc.gcode.split(/\r?\n/).filter((l) => !l.trim().startsWith('(')).join('\n');
    expect(openCodeOnly).not.toMatch(/\bG4[12]\b/);
    const marlinOut = exportDocumentToGcode(openCamDoc, undefined, { postProcessor: 'marlin', cutDepth: 3, stepDown: 3 });
    const marlinCode = marlinOut.gcode.split(/\r?\n/).map((l) => l.replace(/;.*$/, '')).join('\n');
    expect(marlinCode).not.toMatch(/\bG94\b/);

    // 4. Sol P1-2 + P1-5 + P2-3: XLSX self-closing <row r="1"/> keeps row 2 in index 1; CSV preserves empty rows & enforces 5000-row cap aligned with .f2d!
    const selfCloseRowXlsx = createZipArchive([
      { name: 'xl/workbook.xml', data: '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>' },
      { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>' },
      { name: 'xl/worksheets/sheet1.xml', data: '<worksheet><sheetData><row r="1"/><row r="2"><c r="B2"><v>42</v></c></row></sheetData></worksheet>' },
    ]);
    const srParsed = parseXlsxWorkbook(selfCloseRowXlsx);
    expect(srParsed.rows).toEqual([
      ['', ''],
      ['', '42'],
    ]);

    const csvWithBlankDataRow = parseDelimitedTable('A,B\n,\nC,D');
    expect(csvWithBlankDataRow.rows).toEqual([
      ['A', 'B'],
      ['', ''],
      ['C', 'D'],
    ]);

    const csv5001 = Array.from({ length: 5001 }, (_, i) => `R${i},1`).join('\n');
    const overCap = parseDelimitedTable(csv5001);
    expect(overCap.rows).toHaveLength(0);
    expect(overCap.warnings.some((w) => w.includes('5000'))).toBe(true);

    // 5. Sol P1-3: Headerless alphanumeric PNEZD row under auto refuses silent axis swap
    const ambigAlpha = parseAsciiPoints('CP01,5000,2000,12,BM');
    expect(ambigAlpha.points).toHaveLength(0);
    expect(ambigAlpha.warnings.some((w) => /ambiguous/i.test(w))).toBe(true);

    // 6. Sol P1-4: Independent ezdxf-formatted STB binary (single leading quote, mode_color RGB, standard index 12=0.45mm & 16=0.65mm without custom_lineweight_table, trailing NUL)
    const ezdxfStbText = [
      'description="Independent ezdxf STB',
      'aci_table_available=FALSE',
      'plot_style{',
      ' 0{',
      '  name="HeavyCut',
      '  color=-1006632961',
      '  mode_color=-1038090240', // 0xC2200000 -> #200000
      '  color_policy=5',
      '  screen=0',
      '  lineweight=12', // 0.45 mm in standard 27-entry table!
      ' }',
      ' 1{',
      '  name="ThickBorder',
      '  color=-1006632961',
      '  mode_color=-1040187392', // 0xC2000000 -> #000000
      '  color_policy=1',
      '  screen=100',
      '  lineweight=16', // 0.65 mm in standard 27-entry table!
      ' }',
      '}',
      '',
    ].join('\r\n') + '\0';
    const rawEzdxf = new TextEncoder().encode(ezdxfStbText);
    const compEzdxf = deflateZlibStoredSync(rawEzdxf);
    const hdrBuf = new Uint8Array(60);
    hdrBuf.set(new TextEncoder().encode('PIAFILEVERSION_2.0,STBVER1,compress\r\npmzlibcodec'), 0);
    const hdv = new DataView(hdrBuf.buffer);
    hdv.setUint32(48, adler32(compEzdxf) >>> 0, true);
    hdv.setUint32(52, rawEzdxf.length >>> 0, true);
    hdv.setUint32(56, compEzdxf.length >>> 0, true);
    const indepStb = new Uint8Array(60 + compEzdxf.length);
    indepStb.set(hdrBuf, 0);
    indepStb.set(compEzdxf, 60);

    const parsedIndep = parseAutoCadPlotStyleFile(indepStb, 'indep.stb');
    expect(parsedIndep.kind).toBe('stb');
    expect(parsedIndep.stbTable[0].name).toBe('HeavyCut');
    expect(parsedIndep.stbTable[0].outputColor).toBe('#200000');
    expect(parsedIndep.stbTable[0].screening).toBe(0);
    expect(parsedIndep.stbTable[0].lineweightMm).toBeCloseTo(0.45, 2);
    expect(parsedIndep.stbTable[1].name).toBe('ThickBorder');
    expect(parsedIndep.stbTable[1].lineweightMm).toBeCloseTo(0.65, 2);

    // 7. Sol P2-2: inflateZlibSync rejects trailing byte after Adler-32 and CINFO > 7
    const validZlib = deflateZlibStoredSync(new Uint8Array([1, 2, 3, 4]));
    expect(inflateZlibSync(validZlib)).toEqual(new Uint8Array([1, 2, 3, 4]));
    const withTrailing = new Uint8Array(validZlib.length + 1);
    withTrailing.set(validZlib, 0);
    withTrailing[validZlib.length] = 0x00;
    expect(inflateZlibSync(withTrailing)).toBeNull();
    const badCinfo = new Uint8Array(validZlib);
    badCinfo[0] = 0x88; // CINFO=8 (>7), CM=8
    badCinfo[1] = 0x17; // (0x88<<8 | 0x17) % 31 === 0
    expect(inflateZlibSync(badCinfo)).toBeNull();

    // 8. Carbon P2-2: Rich MTEXT absolute height \H10; with base height 5 -> heightScale = 2.0; \C7; contrast-inverted on white PDF
    const absH = parseRichMText('\\H10;BigText', { height: 5 });
    expect(absH[0].spans[0].heightScale).toBeCloseTo(2.0, 4);
    const c7Doc = createBlankDocument('C7Contrast', 'mm');
    c7Doc.entities.push({
      ...makeBaseProps(c7Doc),
      id: createId(),
      type: 'mtext',
      position: pt(10, 20),
      text: '\\C7;VisibleOnWhite',
      height: 5,
      width: 60,
      rotation: 0,
      lineSpacing: 1.35,
    });
    const c7Pdf = bytesToLatin1(exportMultiLayoutPdf(c7Doc));
    expect(c7Pdf).toContain('(VisibleOnWhite) Tj');
    expect(c7Pdf).toContain('0 0 0 RG 0 0 0 rg');

    // 9. Opus R3 P2-A: G41 cutter compensation works cleanly in inch jobs (0.25", 0.5") AND small metric tools (<2.5mm) with default leadIn=0!
    const inchCamDoc = createBlankDocument('InchCam', 'in');
    inchCamDoc.entities.push({
      ...makeBaseProps(inchCamDoc),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [pt(0, 0), pt(4, 0), pt(4, 3), pt(0, 3)],
    });
    for (const dia of [0.25, 0.5]) {
      const inOut = exportDocumentToGcode(inchCamDoc, undefined, {
        units: 'in',
        postProcessor: 'fanuc',
        cutterComp: 'G41',
        toolDiameter: dia,
        cutDepth: 0.25,
        stepDown: 0.25,
      });
      expect(inOut.gcode).toContain('G41 D1');
      expect(inOut.gcode).toContain('G40');
    }
    const smallMmDoc = createBlankDocument('SmallToolMm', 'mm');
    smallMmDoc.entities.push({
      ...makeBaseProps(smallMmDoc),
      id: createId(),
      type: 'polyline',
      closed: true,
      vertices: [pt(0, 0), pt(40, 0), pt(40, 30), pt(0, 30)],
    });
    const smallMmOut = exportDocumentToGcode(smallMmDoc, undefined, {
      units: 'mm',
      postProcessor: 'fanuc',
      cutterComp: 'G41',
      toolDiameter: 2,
      cutDepth: 2,
      stepDown: 2,
    });
    expect(smallMmOut.gcode).toContain('G41 D1');

    // 10. Sol R3 P1-3 + P2-1 + P2-2: headerless numeric 4-col & empty-Z 5-col refused in auto; ezdxf single-quote export & exact ACI 1 = #ff0000; trailing self-closing XLSX row preserved!
    expect(parseAsciiPoints('101,5000,2000,12').points).toHaveLength(0);
    expect(parseAsciiPoints('101,5000,2000,,BM').points).toHaveLength(0);

    const exportedStb = serializeStbFile([{ name: 'HeavyCut', outputColor: '#000000', lineweightMm: 0.5, screening: 100 }]);
    const inflatedStbText = new TextDecoder('utf-8').decode(inflateZlibSync(exportedStb.subarray(60))!);
    expect(inflatedStbText).toContain('name="HeavyCut\r\n');
    expect(inflatedStbText).not.toContain('name="HeavyCut"');
    expect(inflatedStbText.endsWith('\0')).toBe(true);

    const aci1Stb = parseAutoCadPlotStyleFile(
      'aci_table_available=FALSE\r\nplot_style{\r\n 0{\r\n  name="RedPen\r\n  color=-1023410175\r\n  lineweight=0\r\n }\r\n}\r\n',
      'aci1.stb',
    ); // -1023410175 === (0xC3000001 | 0) -> ACI 1 -> exact CAD #ff0000!
    expect(aci1Stb.stbTable[0].outputColor).toBe('#ff0000');

    const trailingEmptyRowXlsx = createZipArchive([
      { name: 'xl/workbook.xml', data: '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>' },
      { name: 'xl/_rels/workbook.xml.rels', data: '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>' },
      { name: 'xl/worksheets/sheet1.xml', data: '<worksheet><sheetData><row r="1"><c r="A1"><v>10</v></c></row><row r="2"><c r="A2"><v>20</v></c></row><row r="3"/></sheetData></worksheet>' },
    ]);
    expect(parseXlsxWorkbook(trailingEmptyRowXlsx).rows).toEqual([['10'], ['20'], ['']]);

    // 11. Sol R4 P1-3 + P2-3 & Opus R4 P3-2 + P3-3:
    // - Mixed-width headerless rows (3-col followed by 4-col) refused in auto
    const mixedHeaderless = parseAsciiPoints('10,20,30\n101,5000,2000,12');
    expect(mixedHeaderless.points).toHaveLength(0);
    expect(mixedHeaderless.warnings.some((w) => /ambiguous/i.test(w))).toBe(true);

    // - PlotStyle custom lineweight 0.37mm preserved verbatim & ACI 12 -> exact CAD #a50000
    const customLwCtb = serializeCtbFile([
      { aci: 1, sourceColor: '#ff0000', outputColor: '#000000', lineweightMm: 0.37, screening: 100, grayscale: false },
    ]);
    const parsedCustomLw = parseAutoCadPlotStyleFile(customLwCtb, 'custom37.ctb');
    expect(parsedCustomLw.ctbTable.find((e) => e.aci === 1)?.lineweightMm).toBeCloseTo(0.37, 3);
    const aci12Stb = parseAutoCadPlotStyleFile(
      'aci_table_available=FALSE\r\nplot_style{\r\n 0{\r\n  name="DarkRed\r\n  color=-1023410164\r\n  lineweight=0\r\n }\r\n}\r\n',
      'aci12.stb',
    ); // -1023410164 === (0xC300000C | 0) -> ACI 12 -> exact ezdxf #a50000!
    expect(aci12Stb.stbTable[0].outputColor).toBe('#a50000');

    // - Open path with G41 & leadIn=0 does NOT emit a forced cutter-comp lead-in stub
    expect(openFanuc.gcode).toContain('G0 X0. Y0.');
    expect(openFanuc.gcode).not.toContain('G1 X0. Y0.');

    // - Mixed-size multi-page PDF underlay under non-uniform shear keeps BOTH pages inside their own transformed AABBs
    const mixedDoc = createBlankDocument('MixedShear', 'mm');
    const mixedUl = createPdfUnderlayEntity(mixedDoc, {
      fileName: 'mixed.pdf',
      pages: [
        [{ ...makeBaseProps(mixedDoc), id: createId(), type: 'line', p1: pt(0, 0), p2: pt(100, 80) }],
        [{ ...makeBaseProps(mixedDoc), id: createId(), type: 'line', p1: pt(0, 0), p2: pt(200, 150) }],
      ],
      width: 100,
      height: 80,
      pageDimensions: [{ width: 100, height: 80 }, { width: 200, height: 150 }],
    });
    const sheared = transformEntityByMatrix(mixedUl.entity, { a: 2, b: 0, c: 0.5, d: 1, e: 10, f: 5 });
    expect(sheared.type).toBe('pdfunderlay');
    if (sheared.type === 'pdfunderlay') {
      expect(sheared.width).toBeCloseTo(240, 3);
      expect(sheared.height).toBeCloseTo(80, 3);
      expect(sheared.pageDimensions?.[1].width).toBeCloseTo(475, 3);
      expect(sheared.pageDimensions?.[1].height).toBeCloseTo(150, 3);
      const p2Switched = { ...sheared, pageNumber: 2, width: sheared.pageDimensions![1].width, height: sheared.pageDimensions![1].height };
      const p2Bb = entityBBox(p2Switched, mixedUl.doc);
      const p2World = getPdfUnderlayWorldEntities(p2Switched, false, mixedUl.doc);
      expect(p2World[0].bbox.minX).toBeGreaterThanOrEqual(p2Bb.minX - 1e-4);
      expect(p2World[0].bbox.maxX).toBeLessThanOrEqual(p2Bb.maxX + 1e-4);
    }
  });

  it('Council-H: Round 5 regressions (3-col survey headers, >4096 PDF bfrange & overwrite budget, DWG partial-recovery rejection, exact ezdxf ACI & 0.375mm LW)', async () => {
    // 1. Sol R5 P1-1 & R6 P2-2: 3-column & 2-column Northing/Easting headers NEVER swap X and Y — even when skipHeader: true!
    const pne3 = parseAsciiPoints('ID,Northing,Easting\nP1,5000,2000');
    expect(pne3.points).toHaveLength(1);
    expect(pne3.points[0].id).toBe('P1');
    expect(pne3.points[0].x).toBe(2000);
    expect(pne3.points[0].y).toBe(5000);
    const ne2 = parseAsciiPoints('Northing,Easting\n5000,2000');
    expect(ne2.points).toHaveLength(1);
    expect(ne2.points[0].x).toBe(2000);
    expect(ne2.points[0].y).toBe(5000);
    const ne2Skip = parseAsciiPoints('Northing,Easting\n5000,2000', { skipHeader: true });
    expect(ne2Skip.points).toHaveLength(1);
    expect(ne2Skip.points[0].x).toBe(2000);
    expect(ne2Skip.points[0].y).toBe(5000);

    // 2. Sol R5 P1-2, R6 P1-2 & Opus R6 P2: PDF bfrange > 4096 decodes cleanly, 2 separate 65k identity fonts succeed, >512B CMap dest & text expansion & overwrite bombs are rejected!
    const buildCmapPdf = (cmapBody: string, hexText: string): Uint8Array => {
      const content = `BT /F1 12 Tf 10 20 Td <${hexText}> Tj ET`;
      const pdfStr = [
        '%PDF-1.4',
        '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
        '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
        '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 6 0 R >> endobj',
        '4 0 obj << /Type /Font /Subtype /Type0 /BaseFont /TestFont /ToUnicode 5 0 R >> endobj',
        `5 0 obj << /Length ${cmapBody.length} >>\nstream\n${cmapBody}\nendstream\nendobj`,
        `6 0 obj << /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj`,
        '%%EOF',
      ].join('\n');
      return new TextEncoder().encode(pdfStr);
    };
    const wideRangeCmap = '1 beginbfrange\n<0000> <1388> <0041>\nendbfrange';
    const wideParsed = await parsePdfPagesForUnderlay(buildCmapPdf(wideRangeCmap, '00001388'));
    const txtEnt = wideParsed.pages[0].find((e) => e.type === 'text');
    expect(txtEnt?.type === 'text' ? txtEnt.text : '').toBe('A' + String.fromCharCode(0x0041 + 0x1388));

    // Opus R6 P2: two separate full 16-bit identity ToUnicode fonts (2 x 65,536 = 131,072 entries) succeed cleanly
    const idCmap = '1 beginbfrange\n<0000> <FFFF> <0000>\nendbfrange';
    const twoIdContent = 'BT /F1 12 Tf 10 20 Td <0041> Tj /F2 12 Tf 10 40 Td <0042> Tj ET';
    const twoIdPdf = new TextEncoder().encode([
      '%PDF-1.4',
      '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
      '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
      '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R /F2 7 0 R >> >> /Contents 6 0 R >> endobj',
      '4 0 obj << /Type /Font /Subtype /Type0 /BaseFont /IdA /ToUnicode 5 0 R >> endobj',
      `5 0 obj << /Length ${idCmap.length} >>\nstream\n${idCmap}\nendstream\nendobj`,
      `6 0 obj << /Length ${twoIdContent.length} >>\nstream\n${twoIdContent}\nendstream\nendobj`,
      '7 0 obj << /Type /Font /Subtype /Type0 /BaseFont /IdB /ToUnicode 8 0 R >> endobj',
      `8 0 obj << /Length ${idCmap.length} >>\nstream\n${idCmap}\nendstream\nendobj`,
      '%%EOF',
    ].join('\n'));
    const twoIdParsed = await parsePdfPagesForUnderlay(twoIdPdf);
    expect(twoIdParsed.pages[0].filter((e) => e.type === 'text')).toHaveLength(2);

    // Sol R6 P1-2: >512-byte CMap destination rejected immediately (ISO 32000-1 §9.10.3)
    const oversizedDestHex = '0041'.repeat(260); // 520 bytes (> 512)
    await expect(
      parsePdfPagesForUnderlay(buildCmapPdf(`1 beginbfchar\n<0001> <${oversizedDestHex}>\nendbfchar`, '0001')),
    ).rejects.toThrow(/ISO 32000-1|512 bytes/i);

    // Sol R6 P1-2: bfrange char-budget bomb (5000 entries x 256 chars = 1.28M > 1M char budget) rejected in O(1)
    const maxDestHex = '0041'.repeat(256); // 512 bytes (legal per entry, 256 UTF-16 chars)
    await expect(
      parsePdfPagesForUnderlay(buildCmapPdf(`1 beginbfrange\n<0000> <1387> <${maxDestHex}>\nendbfrange`, '0000')),
    ).rejects.toThrow(/character budget/i);

    // Sol R6 P1-2: expanded text output bomb (10,000 refs x 256 chars = 2.56M > 2M expanded text budget) rejected!
    const validLigCmap = `1 beginbfchar\n<0001> <${maxDestHex}>\nendbfchar`;
    await expect(
      parsePdfPagesForUnderlay(buildCmapPdf(validLigCmap, '0001'.repeat(8500))),
    ).rejects.toThrow(/expanded text exceeds/i);

    // Sol R7/R8/R9 P3: DISCRIMINATING tests proving:
    //  (a) Simple-font FirstChar > 255 with 270,000 unreachable widths does NOT exhaust the 262,144 budget (would throw without cap!)
    const hugeSimpleWidths = Array.from({ length: 270000 }, () => '500').join(' ');
    const simpleStream = 'BT /F1 12 Tf 10 20 Td (OK) Tj ET';
    const simpleFontPdf = new TextEncoder().encode([
      '%PDF-1.4',
      '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
      '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
      '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj',
      `4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 300 /Widths [${hugeSimpleWidths}] >> endobj`,
      `5 0 obj << /Length ${simpleStream.length} >>\nstream\n${simpleStream}\nendstream\nendobj`,
      '%%EOF',
    ].join('\n'));
    const parsedSimple = await parsePdfPagesForUnderlay(simpleFontPdf);
    expect(parsedSimple.pages[0].some((e) => e.type === 'text' && e.text === 'OK')).toBe(true);

    //  (b) bfchar source codes > 0x10ffff (270,000 entries > 262,144 budget!) are skipped BEFORE charging budget (would throw without cap!)
    const highBfchar = Array.from({ length: 270000 }, () => '<12345678> <0041>').join('\n');
    const parsedHighBfchar = await parsePdfPagesForUnderlay(
      buildCmapPdf(`270000 beginbfchar\n${highBfchar}\nendbfchar`, '0041'),
    );
    expect(parsedHighBfchar.pageCount).toBe(1);

    //  (c) Synthetic TJ kerning spaces count toward the 2,000,000 expanded-text budget:
    //      7,812 * 256 = 1,999,872 chars + 100 'A's = 1,999,972 (PASSES with 0 kerning, FAILS with 99 synthetic spaces = 2,000,071 > 2M!)
    const buildTjThresholdPdf = (kern: number): Uint8Array => {
      const tjBody = `[${Array.from({ length: 100 }, () => '(A)').join(` ${kern} `)}] TJ`;
      const content = `BT /F1 12 Tf 10 20 Td <${'0001'.repeat(7812)}> Tj /F2 12 Tf ${tjBody} ET`;
      return new TextEncoder().encode([
        '%PDF-1.4',
        '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
        '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
        '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 4 0 R /F2 7 0 R >> >> /Contents 6 0 R >> endobj',
        '4 0 obj << /Type /Font /Subtype /Type0 /BaseFont /LigFont /ToUnicode 5 0 R >> endobj',
        `5 0 obj << /Length ${validLigCmap.length} >>\nstream\n${validLigCmap}\nendstream\nendobj`,
        `6 0 obj << /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj`,
        '7 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
        '%%EOF',
      ].join('\n'));
    };
    expect((await parsePdfPagesForUnderlay(buildTjThresholdPdf(0))).pageCount).toBe(1);
    await expect(parsePdfPagesForUnderlay(buildTjThresholdPdf(-500))).rejects.toThrow(/expanded text exceeds/i);

    // Duplicate-key overwrite bomb (> 262,144 entries) rejected!
    const overwriteLines = Array.from({ length: 263000 }, () => '<0001> <0041>').join('\n');
    const overwriteCmap = `263000 beginbfchar\n${overwriteLines}\nendbfchar`;
    await expect(parsePdfPagesForUnderlay(buildCmapPdf(overwriteCmap, '0001'))).rejects.toThrow(
      /aggregate entry budget/i,
    );

    // 3. Sol R5 P1-3 & R6 P3: Native DWG encoder returning 0 entities OR recoveredWithError !== undefined MUST fall back to AC1004!
    const nonEmptyDoc = createBlankDocument('NonEmptyDwg', 'mm');
    nonEmptyDoc.entities.push({
      ...makeBaseProps(nonEmptyDoc),
      id: createId(),
      type: 'line',
      p1: pt(0, 0),
      p2: pt(100, 0),
    });
    const emptyAc1004Doc = createBlankDocument('EmptyOnly', 'mm');
    const emptyNativeBytes = (await exportDocumentToDwgModern(emptyAc1004Doc, { version: 'AC1004' })).bytes;
    const emptyNativeRes = await exportDocumentToDwgModern(nonEmptyDoc, {
      version: 'AC1024',
      nativeEncoder: async () => emptyNativeBytes,
    });
    expect(emptyNativeRes.encoderBackend).toBe('pure-ts-ac1015');
    expect(emptyNativeRes.warnings.some((w) => /verification|0 model entities/i.test(w))).toBe(true);

    // Permanent recoveredWithError regression test (Sol R6 P3)
    const fsModName2 = 'node:fs';
    const fsMod2 = (await import(/* @vite-ignore */ fsModName2)) as { readFileSync: (p: string) => Uint8Array };
    const realAc1024Buf = new Uint8Array(fsMod2.readFileSync('test-lab/corpus/public/dwg/r2010-ac1024-example.dwg'));
    const realParsedClean = await parseDwg(realAc1024Buf, 'r2010-ac1024-example.dwg');
    const spyPartial = vi.spyOn(dwgReader, 'parseDwg').mockResolvedValueOnce({
      doc: realParsedClean.doc,
      version: 'AC1024',
      unknownEntityCount: 0,
      recoveredWithError: 256,
    });
    try {
      const partialRes = await exportDocumentToDwgModern(realParsedClean.doc, {
        version: 'AC1024',
        nativeEncoder: async () => realAc1024Buf,
      });
      expect(partialRes.encoderBackend).toBe('pure-ts-ac1015');
      expect(partialRes.actualVersion).toBe('AC1015');
      expect(partialRes.warnings.some((w) => /partially recovered|error 256/i.test(w))).toBe(true);
    } finally {
      spyPartial.mockRestore();
    }

    // 4. Sol R5 P2-2: Exact ezdxf ACI palette (ACI 23 = #a56752, ACI 251 = #656565) & 3-decimal custom lineweight 0.375mm preserved verbatim!
    const aci23Stb = parseAutoCadPlotStyleFile(
      'aci_table_available=FALSE\r\nplot_style{\r\n 0{\r\n  name="Aci23\r\n  color=-1023410153\r\n  lineweight=0\r\n }\r\n 1{\r\n  name="Aci251\r\n  color=-1023409925\r\n  lineweight=0\r\n }\r\n}\r\n',
      'aci23.stb',
    ); // 0xC3000017 = -1023410153 (ACI 23), 0xC30000FB = -1023409925 (ACI 251)
    expect(aci23Stb.stbTable[0].outputColor).toBe('#a56752');
    expect(aci23Stb.stbTable[1].outputColor).toBe('#656565');

    const lw375Ctb = serializeCtbFile([
      { aci: 2, sourceColor: '#ffff00', outputColor: '#000000', lineweightMm: 0.375, screening: 100, grayscale: false },
    ]);
    const parsedLw375 = parseAutoCadPlotStyleFile(lw375Ctb, 'lw375.ctb');
    expect(parsedLw375.ctbTable.find((e) => e.aci === 2)?.lineweightMm).toBeCloseTo(0.375, 4);
  });
});
