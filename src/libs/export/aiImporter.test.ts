import { describe, expect, it } from 'vitest';
import {
  joinEntities,
  overkillDocument,
  sampleSplineEntity,
  trimEntityAtPoint,
} from '@core/index';
import { handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { nestParts2D } from '@cam/index';
import { parseDxf, writeDxf } from '@dxf/index';
import {
  applyLaserCleanupToDocument,
  cleanDocumentForLaser,
  getDefaultLaserProfile,
} from '../laser/laserCleanup';
import { parseExternalCadFileForNesting } from '../../components/nestingFileLoader';
import { importAiToCadDocument } from './aiImporter';
import { bytesToLatin1, cubicPoint, PT_TO_MM } from './pdfImporter';
import { checkVectorImportSize, VECTOR_IMPORT_ENTITIES } from './vectorImportLimits';
import { exportDocumentToSvg } from './svgExporter';

const MM_TO_PT = 1 / PT_TO_MM;
const KAPPA = (4 * (Math.SQRT2 - 1)) / 3; // Standard Illustrator 4-bezier circle constant (~0.55228475)

const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

/** Assemble a minimal PDF-compatible .ai from object bodies; object N is bodies[N - 1] */
function buildPdfAi(bodies: Array<string | { dict: string; stream: Uint8Array }>, extraTrailer = ''): Uint8Array {
  const chunks: Uint8Array[] = [ascii('%PDF-1.6\n')];
  bodies.forEach((body, i) => {
    if (typeof body === 'string') {
      chunks.push(ascii(`${i + 1} 0 obj\n${body}\nendobj\n`));
    } else {
      chunks.push(ascii(`${i + 1} 0 obj\n<< ${body.dict} /Length ${body.stream.length} >>\nstream\n`));
      chunks.push(body.stream, ascii('\nendstream\nendobj\n'));
    }
  });
  chunks.push(ascii(`trailer\n<< /Root 1 0 R ${extraTrailer} >>\n%%EOF\n`));
  const out = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

/** Generate standard Illustrator 4-cubic circle commands in points */
function pdfCircleOps(cxPt: number, cyPt: number, rPt: number, paintOp = 'S'): string {
  const k = rPt * KAPPA;
  const f = (n: number) => n.toFixed(6);
  return [
    `${f(cxPt + rPt)} ${f(cyPt)} m`,
    `${f(cxPt + rPt)} ${f(cyPt + k)} ${f(cxPt + k)} ${f(cyPt + rPt)} ${f(cxPt)} ${f(cyPt + rPt)} c`,
    `${f(cxPt - k)} ${f(cyPt + rPt)} ${f(cxPt - rPt)} ${f(cyPt + k)} ${f(cxPt - rPt)} ${f(cyPt)} c`,
    `${f(cxPt - rPt)} ${f(cyPt - k)} ${f(cxPt - k)} ${f(cyPt - rPt)} ${f(cxPt)} ${f(cyPt - rPt)} c`,
    `${f(cxPt + k)} ${f(cyPt - rPt)} ${f(cxPt + rPt)} ${f(cyPt - k)} ${f(cxPt + rPt)} ${f(cyPt)} c`,
    `h ${paintOp}`,
  ].join('\n');
}

/** Generate an Illustrator-style rounded rectangle (4 straight sides + 4 90-degree cubic fillets) in points */
function pdfRoundedRectOps(x: number, y: number, w: number, h: number, r: number, paintOp = 'S'): string {
  const k = r * KAPPA;
  const f = (n: number) => n.toFixed(6);
  return [
    `${f(x + r)} ${f(y)} m`,
    `${f(x + w - r)} ${f(y)} l`,
    `${f(x + w - r + k)} ${f(y)} ${f(x + w)} ${f(y + r - k)} ${f(x + w)} ${f(y + r)} c`,
    `${f(x + w)} ${f(y + h - r)} l`,
    `${f(x + w)} ${f(y + h - r + k)} ${f(x + w - r + k)} ${f(y + h)} ${f(x + w - r)} ${f(y + h)} c`,
    `${f(x + r)} ${f(y + h)} l`,
    `${f(x + r - k)} ${f(y + h)} ${f(x)} ${f(y + h - r + k)} ${f(x)} ${f(y + h - r)} c`,
    `${f(x)} ${f(y + r)} l`,
    `${f(x)} ${f(y + r - k)} ${f(x + r - k)} ${f(y)} ${f(x + r)} ${f(y)} c`,
    `h ${paintOp}`,
  ].join('\n');
}

describe('AIIMPORT — Adobe Illustrator (.ai) Importer', () => {
  it('imports PDF-compatible .ai with Illustrator OCG layers, 4-bezier circles, arcs, splines, clipping exclusion & text', async () => {
    const cxMm = 50;
    const cyMm = 40;
    const rMm = 15; // 30 mm diameter circle

    // 180° open semicircle (2 × 90° cubics) at (120, 40) mm, R = 20 mm
    const acx = 120 * MM_TO_PT;
    const acy = 40 * MM_TO_PT;
    const ar = 20 * MM_TO_PT;
    const ak = ar * KAPPA;

    // Non-circular open cubic S-curve in mm: (10,90) -> (40,130), (70,50) -> (100,90)
    const sc0 = { x: 10 * MM_TO_PT, y: 90 * MM_TO_PT };
    const sc1 = { x: 40 * MM_TO_PT, y: 130 * MM_TO_PT };
    const sc2 = { x: 70 * MM_TO_PT, y: 50 * MM_TO_PT };
    const sc3 = { x: 100 * MM_TO_PT, y: 90 * MM_TO_PT };

    const stream = [
      // White artboard background fill — MUST NOT become laser cut geometry
      '1 1 1 rg 0 0 600 450 re f',
      // CMYK white background fill — MUST NOT become laser cut geometry
      '0 0 0 0 k 0 0 600 450 re f',
      // Clipping paths (W n and W* n) — MUST NOT become laser cut geometry
      '10 10 500 350 re W n',
      '20 20 400 300 re W* n',
      // Invisible zero-opacity ExtGState mask — MUST NOT become laser cut geometry
      'q /GS0 gs 0 0 0 RG 5 5 100 100 re S Q',

      // Layer 1: Cut (red stroke) with nested /Artifact BDC..EMC that must NOT pop Cut!
      '/OC /MC0 BDC',
      '1 0 0 RG 0.5 w',
      '/Artifact << /Type /Layout >> BDC',
      'EMC',
      pdfCircleOps(cxMm * MM_TO_PT, cyMm * MM_TO_PT, rMm * MM_TO_PT, 'S'),
      pdfRoundedRectOps(10 * MM_TO_PT, 10 * MM_TO_PT, 80 * MM_TO_PT, 60 * MM_TO_PT, 8 * MM_TO_PT, 'S'),
      'EMC',

      // Layer 2: Engrave (blue stroke) — 180° arc + non-circular S-curve + label text
      '/OC /MC1 BDC',
      '0 0 1 RG 0.25 w',
      `${(acx + ar).toFixed(4)} ${acy.toFixed(4)} m`,
      `${(acx + ar).toFixed(4)} ${(acy + ak).toFixed(4)} ${(acx + ak).toFixed(4)} ${(acy + ar).toFixed(4)} ${acx.toFixed(4)} ${(acy + ar).toFixed(4)} c`,
      `${(acx - ak).toFixed(4)} ${(acy + ar).toFixed(4)} ${(acx - ar).toFixed(4)} ${(acy + ak).toFixed(4)} ${(acx - ar).toFixed(4)} ${acy.toFixed(4)} c`,
      'S',
      `${sc0.x.toFixed(4)} ${sc0.y.toFixed(4)} m ${sc1.x.toFixed(4)} ${sc1.y.toFixed(4)} ${sc2.x.toFixed(4)} ${sc2.y.toFixed(4)} ${sc3.x.toFixed(4)} ${sc3.y.toFixed(4)} c S`,
      '0 0 1 rg BT /F1 12 Tf 1 0 0 1 28.3465 28.3465 Tm (PART-A1) Tj ET',
      'EMC',

      // Layer 3: Guides (hidden/OFF in /OCProperties /D /OFF)
      '/OC /MC2 BDC',
      '0 1 0 RG 0 0 m 283.4646 0 l S',
      'EMC',

      // Layer 4: UTF-16BE OCG name ("Ø-Holes")
      '/OC /MC3 BDC',
      '1 0 0 RG',
      pdfCircleOps(150 * MM_TO_PT, 40 * MM_TO_PT, 5 * MM_TO_PT, 'S'),
      'EMC',
    ].join('\n');

    const aiBytes = buildPdfAi([
      '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [6 0 R 7 0 R 8 0 R 9 0 R] /D << /OFF [8 0 R] >> >> >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 600 450] >>',
      '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> /ExtGState << /GS0 << /ca 0 /CA 0 >> >> /Properties << /MC0 6 0 R /MC1 7 0 R /MC2 8 0 R /MC3 9 0 R >> >> /Contents 4 0 R >>',
      { dict: '', stream: ascii(stream) },
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      '<< /Type /OCG /Name (Cut) >>',
      '<< /Type /OCG /Name (Engrave) >>',
      '<< /Type /OCG /Name (Guides) >>',
      '<< /Type /OCG /Name <FEFF00D8002D0048006F006C00650073> >>',
    ]);

    const res = await importAiToCadDocument(aiBytes, 'LaserBracket.ai');
    expect(res.format).toBe('pdf-compatible');
    expect(res.doc.name).toBe('LaserBracket');
    expect(res.doc.settings.units).toBe('mm');
    expect(res.artboardCount).toBe(1);
    expect(res.warnings).toEqual([]);

    // Exact Illustrator OCG layers preserved (including UTF-16BE + visibility)
    expect(res.layers).toEqual(expect.arrayContaining(['Cut', 'Engrave', 'Guides', 'Ø-Holes']));
    const cutLayer = res.doc.layers.find((l) => l.name === 'Cut');
    const guidesLayer = res.doc.layers.find((l) => l.name === 'Guides');
    expect(cutLayer?.visible).toBe(true);
    expect(cutLayer?.color).toBe('#ff0000');
    expect(guidesLayer?.visible).toBe(false);

    // Clipping paths, white fills, and 0-opacity masks produced ZERO entities:
    // Expected: 2 circles + 1 rounded-rect polyline + 1 arc + 1 spline + 1 guide line + 1 text = 7 entities
    expect(res.vectorCount).toBe(6);
    expect(res.textCount).toBe(1);
    expect(res.circleCount).toBe(2);
    expect(res.arcCount).toBe(1);
    expect(res.splineCount).toBe(1);

    // 4-bezier Illustrator circle -> native CAD CircleEntity accurate to < 0.01 mm
    const bigCircle = res.doc.entities.find(
      (e): e is Extract<typeof e, { type: 'circle' }> => e.type === 'circle' && e.layer === 'Cut',
    );
    expect(bigCircle).toBeDefined();
    expect(bigCircle!.center.x).toBeCloseTo(cxMm, 2);
    expect(bigCircle!.center.y).toBeCloseTo(cyMm, 2);
    expect(bigCircle!.radius).toBeCloseTo(rMm, 2);

    // UTF-16BE layer circle
    const holeCircle = res.doc.entities.find(
      (e): e is Extract<typeof e, { type: 'circle' }> => e.type === 'circle' && e.layer === 'Ø-Holes',
    );
    expect(holeCircle).toBeDefined();
    expect(holeCircle!.radius).toBeCloseTo(5, 2);

    // Rounded rectangle -> closed Polyline with 4 circular fillet bulges
    const rounded = res.doc.entities.find(
      (e): e is Extract<typeof e, { type: 'polyline' }> => e.type === 'polyline' && e.layer === 'Cut',
    );
    expect(rounded).toBeDefined();
    expect(rounded!.closed).toBe(true);
    const bulgedVerts = rounded!.vertices.filter((v) => v.bulge && Math.abs(v.bulge) > 0.1);
    expect(bulgedVerts).toHaveLength(4);
    for (const bv of bulgedVerts) {
      // 90° CCW fillet => bulge = tan(pi/8) ≈ 0.41421356
      expect(Math.abs(bv.bulge!)).toBeCloseTo(Math.tan(Math.PI / 8), 3);
    }

    // 180° semicircle -> native CAD ArcEntity
    const arc = res.doc.entities.find((e): e is Extract<typeof e, { type: 'arc' }> => e.type === 'arc');
    expect(arc).toBeDefined();
    expect(arc!.layer).toBe('Engrave');
    expect(arc!.center.x).toBeCloseTo(120, 2);
    expect(arc!.center.y).toBeCloseTo(40, 2);
    expect(arc!.radius).toBeCloseTo(20, 2);

    // Non-circular S-curve -> exact degree-3 NURBS SplineEntity matching analytical Bezier < 0.001 mm
    const spline = res.doc.entities.find((e): e is Extract<typeof e, { type: 'spline' }> => e.type === 'spline');
    expect(spline).toBeDefined();
    expect(spline!.mode).toBe('cv');
    expect(spline!.degree).toBe(3);
    const sampled = sampleSplineEntity(spline!, 16);
    const exactMid = cubicPoint({ x: 10, y: 90 }, { x: 40, y: 130 }, { x: 70, y: 50 }, { x: 100, y: 90 }, 0.5);
    const sampledMid = sampled[Math.floor(sampled.length / 2)];
    expect(Math.hypot(sampledMid.x - exactMid.x, sampledMid.y - exactMid.y)).toBeLessThan(0.01);

    // Interactive TRIM works directly on imported Illustrator NURBS splines!
    const trimDoc = {
      ...res.doc,
      entities: [
        spline!,
        {
          id: 'cutter-vert',
          type: 'line' as const,
          layer: 'Cut',
          color: '#ff0000',
          linetype: 'CONTINUOUS' as const,
          lineweight: -1,
          ltscale: 1,
          visible: true,
          p1: { x: 55, y: 40 },
          p2: { x: 55, y: 140 },
        },
      ],
    };
    const trimSt = startCommand('TRIM', trimDoc, new Set()).nextState!;
    const clickOnSpline = cubicPoint({ x: 10, y: 90 }, { x: 40, y: 130 }, { x: 70, y: 50 }, { x: 100, y: 90 }, 0.85);
    const trimmedSplineRes = handleCommandPoint(trimSt, clickOnSpline, trimDoc, 5);
    expect(trimmedSplineRes.docPatch).toBeDefined();
    const afterSplineTrim = trimmedSplineRes.docPatch!(trimDoc);
    const survivingSpline = afterSplineTrim.entities.find(
      (e): e is Extract<typeof e, { type: 'spline' }> => e.type === 'spline',
    );
    expect(survivingSpline).toBeDefined();
    const survivingMaxX = Math.max(...sampleSplineEntity(survivingSpline!, 16).map((p) => p.x));
    expect(survivingMaxX).toBeCloseTo(55, 0);

    // Text on Engrave layer
    const txt = res.doc.entities.find((e): e is Extract<typeof e, { type: 'text' }> => e.type === 'text');
    expect(txt?.text).toBe('PART-A1');
    expect(txt?.layer).toBe('Engrave');
  });

  it('handles compound shapes with holes, negative MediaBox, /Rotate, /UserUnit, and multi-artboard layout', async () => {
    // Artboard 1: shifted negative MediaBox [-100, -50, 183.464567, 233.464567] = 100x100 mm
    // Compound filled shape: outer 80x80 mm square + inner 20 mm diameter hole
    const compoundStream = [
      '0 0 0 rg',
      `${(-100 + 10 * MM_TO_PT).toFixed(4)} ${(-50 + 10 * MM_TO_PT).toFixed(4)} ${(80 * MM_TO_PT).toFixed(4)} ${(80 * MM_TO_PT).toFixed(4)} re`,
      pdfCircleOps(-100 + 50 * MM_TO_PT, -50 + 50 * MM_TO_PT, 10 * MM_TO_PT, 'f'),
    ].join('\n');

    // Artboard 2: 50x50 user units with /UserUnit 2 => 100x100 pt = 35.278 mm, line from (0,0) to (36,0) => 25.4 mm
    const board2Stream = '0 0 0 RG 0 0 m 36 0 l S';

    const aiBytes = buildPdfAi([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [-100 -50 183.464567 233.464567] /Contents 4 0 R >>',
      { dict: '', stream: ascii(compoundStream) },
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 50 50] /UserUnit 2 /Contents 6 0 R >>',
      { dict: '', stream: ascii(board2Stream) },
    ]);

    const res = await importAiToCadDocument(aiBytes, 'MultiBoard.ai');
    expect(res.artboardCount).toBe(2);
    expect(res.layers).toEqual(expect.arrayContaining(['AI_Geometry', 'AI_Text']));

    // Outer square normalized cleanly to [10..90, 10..90] mm
    const outer = res.doc.entities.find((e): e is Extract<typeof e, { type: 'polyline' }> => e.type === 'polyline');
    expect(outer).toBeDefined();
    expect(outer!.closed).toBe(true);
    const xs = outer!.vertices.map((v) => v.x);
    const ys = outer!.vertices.map((v) => v.y);
    expect(Math.min(...xs)).toBeCloseTo(10, 2);
    expect(Math.max(...xs)).toBeCloseTo(90, 2);
    expect(Math.min(...ys)).toBeCloseTo(10, 2);
    expect(Math.max(...ys)).toBeCloseTo(90, 2);

    // Inner hole is a true circle at (50, 50) mm, r = 10 mm
    const hole = res.doc.entities.find((e): e is Extract<typeof e, { type: 'circle' }> => e.type === 'circle');
    expect(hole).toBeDefined();
    expect(hole!.center.x).toBeCloseTo(50, 2);
    expect(hole!.center.y).toBeCloseTo(50, 2);
    expect(hole!.radius).toBeCloseTo(10, 2);

    // Artboard 2 line is shifted right of Artboard 1 (~110 mm) and length = 36 * 2 * PT_TO_MM = 25.4 mm
    const line2 = res.doc.entities.find((e): e is Extract<typeof e, { type: 'line' }> => e.type === 'line');
    expect(line2).toBeDefined();
    expect(line2!.p1.x).toBeCloseTo(110, 1);
    expect(Math.hypot(line2!.p2.x - line2!.p1.x, line2!.p2.y - line2!.p1.y)).toBeCloseTo(25.4, 2);
  });

  it('detects non-PDF-compatible .ai placeholder and returns an actionable error', async () => {
    const placeholderStream = [
      'BT /F1 12 Tf 1 0 0 1 72 700 Tm',
      '(This is an Adobe Illustrator File that was saved without PDF Content.) Tj',
      '0 -18 Td (To Place or open this file in other applications, re-save with "Create PDF Compatible File".) Tj',
      'ET',
    ].join('\n');

    const aiBytes = buildPdfAi([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 612 792] >>',
      '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
      { dict: '', stream: ascii(placeholderStream) },
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ]);

    await expect(importAiToCadDocument(aiBytes, 'NoPdfCompat.ai')).rejects.toThrow(
      /Create PDF Compatible File.*SVG \/ DXF/i,
    );
  });

  it('imports legacy PostScript .ai (%!PS-Adobe-3.0) with AI5 layers, BoundingBox, circles, curves, transforms & DOS EPS wrapper', async () => {
    const rPt = 10 * MM_TO_PT;
    const k = rPt * KAPPA;
    const cx = 50 * MM_TO_PT;
    const cy = 50 * MM_TO_PT;

    const legacyPs = [
      '%!PS-Adobe-3.0',
      '%%Creator: Adobe Illustrator(R) 8.0',
      '%%Title: LegacyBracket.ai',
      '%%BoundingBox: 0 0 283 283',
      '%%HiResBoundingBox: 0 0 283.4646 283.4646',
      '%%BeginProlog',
      '/Adobe_IllustratorA_vars 72 dict def',
      '/m { moveto } bind def',
      '%%EndProlog',
      '%AI5_BeginLayer',
      '1 1 1 1 0 0 0 255 0 0 Lb',
      '(Cut) Ln',
      '1 0 0 XA',
      '0.5 w',
      // Clipping group (W n must be ignored)
      'q',
      '0 0 m 283 0 l 283 283 l 0 283 l W n',
      'Q',
      // 100x50 mm rectangle in points
      '0 0 m',
      `${(100 * MM_TO_PT).toFixed(4)} 0 L`,
      `${(100 * MM_TO_PT).toFixed(4)} ${(50 * MM_TO_PT).toFixed(4)} L`,
      `0 ${(50 * MM_TO_PT).toFixed(4)} L`,
      's',
      // 4-bezier circle (diameter 20 mm) centered at (50, 50) mm
      `${(cx + rPt).toFixed(4)} ${cy.toFixed(4)} m`,
      `${(cx + rPt).toFixed(4)} ${(cy + k).toFixed(4)} ${(cx + k).toFixed(4)} ${(cy + rPt).toFixed(4)} ${cx.toFixed(4)} ${(cy + rPt).toFixed(4)} c`,
      `${(cx - k).toFixed(4)} ${(cy + rPt).toFixed(4)} ${(cx - rPt).toFixed(4)} ${(cy + k).toFixed(4)} ${(cx - rPt).toFixed(4)} ${cy.toFixed(4)} c`,
      `${(cx - rPt).toFixed(4)} ${(cy - k).toFixed(4)} ${(cx - k).toFixed(4)} ${(cy - rPt).toFixed(4)} ${cx.toFixed(4)} ${(cy - rPt).toFixed(4)} c`,
      `${(cx + k).toFixed(4)} ${(cy - rPt).toFixed(4)} ${(cx + rPt).toFixed(4)} ${(cy - k).toFixed(4)} ${(cx + rPt).toFixed(4)} ${cy.toFixed(4)} c`,
      's',
      'LB',
      '%AI5_EndLayer',
      '%AI5_BeginLayer',
      '1 1 1 1 0 0 1 0 0 255 Lb',
      '(Engrave) Ln',
      '0 0 1 XA',
      'gsave',
      '[1 0 0 1 28.3465 28.3465] concat',
      '0 0 m 56.6929 0 l S',
      'grestore',
      'LB',
      '%AI5_EndLayer',
      '%%Trailer',
      '%%EOF',
    ].join('\n');

    const res = await importAiToCadDocument(ascii(legacyPs), 'LegacyBracket.ai');
    expect(res.format).toBe('legacy-postscript');
    expect(res.layers).toEqual(expect.arrayContaining(['Cut', 'Engrave']));
    expect(res.vectorCount).toBe(3);
    expect(res.circleCount).toBe(1);

    const rect = res.doc.entities.find((e): e is Extract<typeof e, { type: 'polyline' }> => e.type === 'polyline');
    expect(rect?.closed).toBe(true);
    expect(rect?.layer).toBe('Cut');
    expect(Math.max(...rect!.vertices.map((v) => v.x))).toBeCloseTo(100, 2);
    expect(Math.max(...rect!.vertices.map((v) => v.y))).toBeCloseTo(50, 2);

    const circle = res.doc.entities.find((e): e is Extract<typeof e, { type: 'circle' }> => e.type === 'circle');
    expect(circle?.layer).toBe('Cut');
    expect(circle!.center.x).toBeCloseTo(50, 2);
    expect(circle!.radius).toBeCloseTo(10, 2);

    const engraveLine = res.doc.entities.find((e): e is Extract<typeof e, { type: 'line' }> => e.type === 'line');
    expect(engraveLine?.layer).toBe('Engrave');
    expect(engraveLine!.p1.x).toBeCloseTo(10, 2);
    expect(engraveLine!.p2.x).toBeCloseTo(30, 2);

    // Also verify DOS EPS binary wrapper (C5 D0 D3 C6) around the same PostScript payload
    const psBytes = ascii(legacyPs);
    const wrapped = new Uint8Array(30 + psBytes.length);
    wrapped.set([0xc5, 0xd0, 0xd3, 0xc6], 0);
    const view = new DataView(wrapped.buffer);
    view.setUint32(4, 30, true);
    view.setUint32(8, psBytes.length, true);
    wrapped.set(psBytes, 30);

    const epsRes = await importAiToCadDocument(wrapped, 'WrappedLegacy.ai');
    expect(epsRes.format).toBe('legacy-postscript');
    expect(epsRes.vectorCount).toBe(3);
    expect(epsRes.circleCount).toBe(1);
  });

  it('safely rejects empty, malformed, unsupported binary, encrypted, and oversized .ai inputs', async () => {
    await expect(importAiToCadDocument(new Uint8Array(0), 'empty.ai')).rejects.toThrow(/empty/i);
    await expect(importAiToCadDocument(ascii('not an illustrator file'), 'bad.ai')).rejects.toThrow(
      /Create PDF Compatible File/i,
    );

    // Encrypted PDF-compatible .ai
    const encrypted = buildPdfAi(
      ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>'],
      '/Encrypt 99 0 R',
    );
    await expect(importAiToCadDocument(encrypted, 'locked.ai')).rejects.toThrow(/Encrypted/i);

    // Unsupported binary-only legacy PostScript .ai with 0 vector paths
    const binaryOnly = ascii('%!PS-Adobe-3.0\n%AI12_CompressedData\n%%BeginBinary: 4\nABCD\n%%EndBinary\n%%EOF');
    await expect(importAiToCadDocument(binaryOnly, 'bin.ai')).rejects.toThrow(/Create PDF Compatible File/i);

    // Malformed DOS EPS header (out-of-bounds offset)
    const badEps = new Uint8Array(32);
    badEps.set([0xc5, 0xd0, 0xd3, 0xc6], 0);
    new DataView(badEps.buffer).setUint32(4, 999999, true);
    new DataView(badEps.buffer).setUint32(8, 100, true);
    await expect(importAiToCadDocument(badEps, 'bad-eps.ai')).rejects.toThrow(/Malformed DOS EPS/i);

    // Both PDF and Illustrator check this before reading or decoding the file.
    const limit = 250 * 1024 * 1024;
    expect(() => checkVectorImportSize(limit - 1)).not.toThrow();
    expect(() => checkVectorImportSize(limit)).not.toThrow();
    expect(() => checkVectorImportSize(limit + 1)).toThrow(/250 MiB.*split/i);
    expect(VECTOR_IMPORT_ENTITIES).toBe(500_000);
  });

  it('preserves binary offsets and all byte values across decoder chunks', () => {
    const bytes = Uint8Array.from({ length: 0x8000 + 257 }, (_, i) => i % 256);
    const text = bytesToLatin1(bytes);
    expect(text.length).toBe(bytes.length);
    expect(bytes.every((b, i) => text.charCodeAt(i) === b)).toBe(true);
  });

  it('uses the trailer bounding box across mixed line endings in long Illustrator files', async () => {
    const ps = '%!PS-Adobe-3.0\r%%BoundingBox: (atend)\r\n' + '% comment\n'.repeat(650)
      + '72 144 m 144 216 l S\r%%HiResBoundingBox: 72 144 216 288\r\n%%EOF';
    const result = await importAiToCadDocument(ascii(ps));
    expect(result.doc.entities).toMatchObject([{ type: 'line', p1: { x: 0, y: 0 } }]);
  });

  it('supports end-to-end laser workflow: .ai import -> TRIM -> OVERKILL -> JOIN -> LASERCLEAN -> NEST -> DXFOUT & SVGOUT', async () => {
    // Laser part:
    // - 100x60 mm closed outer rectangle on layer "Cut"
    // - 2 circular mounting holes (R = 8 mm) at (25, 30) and (75, 30) on layer "Cut"
    // - 1 protruding line from (50, 30) to (130, 30) crossing the right edge at x=100 (to TRIM)
    // - 2 identical overlapping lines from (0, 80) to (40, 80) (for OVERKILL)
    // - 2 adjacent open lines (0, 90)->(20, 90) and (20, 90)->(20, 110) (for JOIN)
    // - 1 non-cut text note "CUT 3MM STEEL" on layer "Notes" (for LASERCLEAN)
    const pt = (mm: number) => (mm * MM_TO_PT).toFixed(4);
    const stream = [
      '/OC /MC0 BDC',
      '1 0 0 RG 0.25 w',
      `0 0 ${pt(100)} ${pt(60)} re S`,
      pdfCircleOps(25 * MM_TO_PT, 30 * MM_TO_PT, 8 * MM_TO_PT, 'S'),
      pdfCircleOps(75 * MM_TO_PT, 30 * MM_TO_PT, 8 * MM_TO_PT, 'S'),
      // Protruding line to trim at x = 115 (outside the 100x60 rect)
      `${pt(50)} ${pt(30)} m ${pt(130)} ${pt(30)} l S`,
      // Duplicate overlapping line pair for OVERKILL
      `${pt(0)} ${pt(80)} m ${pt(40)} ${pt(80)} l S`,
      `${pt(0)} ${pt(80)} m ${pt(40)} ${pt(80)} l S`,
      // Adjacent open line pair for JOIN
      `${pt(0)} ${pt(90)} m ${pt(20)} ${pt(90)} l S`,
      `${pt(20)} ${pt(90)} m ${pt(20)} ${pt(110)} l S`,
      'EMC',
      '/OC /MC1 BDC',
      '0 0 1 rg BT /F1 10 Tf 1 0 0 1 10 200 Tm (CUT 3MM STEEL) Tj ET',
      'EMC',
    ].join('\n');

    const aiBytes = buildPdfAi([
      '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [6 0 R 7 0 R] >> >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 500 400] >>',
      '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >> /Properties << /MC0 6 0 R /MC1 7 0 R >> >> /Contents 4 0 R >>',
      { dict: '', stream: ascii(stream) },
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      '<< /Type /OCG /Name (Cut) >>',
      '<< /Type /OCG /Name (Notes) >>',
    ]);

    // 1. Import .ai
    const imported = await importAiToCadDocument(aiBytes, 'BracketPart.ai');
    let doc = imported.doc;
    expect(imported.circleCount).toBe(2);

    // 2. TRIM the protruding line outside the outer rectangle (click at x=115, y=30)
    const protruding = doc.entities.find(
      (e): e is Extract<typeof e, { type: 'line' }> =>
        e.type === 'line' && Math.abs(e.p2.x - 130) < 0.1 && Math.abs(e.p1.x - 50) < 0.1,
    );
    expect(protruding).toBeDefined();
    const trimRes = trimEntityAtPoint(doc, protruding!, { x: 115, y: 30 });
    expect(trimRes).not.toBeNull();
    doc = {
      ...doc,
      entities: [
        ...doc.entities.filter((e) => !trimRes!.removeIds.includes(e.id)),
        ...trimRes!.addEntities,
      ],
    };
    const trimmedSeg = trimRes!.addEntities.find((e): e is Extract<typeof e, { type: 'line' }> => e.type === 'line');
    expect(trimmedSeg).toBeDefined();
    expect(Math.max(trimmedSeg!.p1.x, trimmedSeg!.p2.x)).toBeCloseTo(100, 1);

    // 3. OVERKILL removes duplicate overlapping line at y=80
    const overkillRes = overkillDocument(doc, 0.05);
    expect(overkillRes.removedCount).toBeGreaterThanOrEqual(1);
    doc = overkillRes.doc;

    // 4. JOIN merges the two adjacent open lines at (0,90)->(20,90)->(20,110) into one Polyline
    const openCandidates = doc.entities.filter(
      (e) => e.type === 'line' && (Math.abs(e.p1.y - 90) < 0.2 || Math.abs(e.p2.y - 110) < 0.2),
    );
    expect(openCandidates.length).toBe(2);
    const joined = joinEntities(openCandidates, 0.05);
    expect(joined.joined).toHaveLength(1);
    expect(joined.joined[0].vertices).toHaveLength(3);

    // 5. LASERCLEAN strips non-cut text while preserving the cut contour & circular holes
    const laserRes = cleanDocumentForLaser(doc, getDefaultLaserProfile());
    const cleanedDoc = applyLaserCleanupToDocument(doc, laserRes);
    expect(cleanedDoc.entities.some((e) => e.type === 'text')).toBe(false);
    expect(cleanedDoc.entities.filter((e) => e.type === 'circle')).toHaveLength(2);
    expect(cleanedDoc.entities.some((e) => e.type === 'polyline' && e.closed)).toBe(true);

    // 6. NEST detects the imported .ai bracket with its 2 circular holes and nests it cleanly
    const partEntityIds = cleanedDoc.entities
      .filter((e) => e.type === 'circle' || (e.type === 'polyline' && e.closed))
      .map((e) => e.id);
    const nestRes = nestParts2D(cleanedDoc, partEntityIds, {
      sheetWidth: 300,
      sheetHeight: 200,
      spacing: 5,
      sheetMargin: 5,
      allowedRotationsDeg: [0, 90],
      quality: 'fast',
      gravity: 'bottom-left',
      origin: { x: 0, y: 0 },
      groupHoles: true,
    });
    expect(nestRes.placements.length).toBeGreaterThanOrEqual(1);
    expect(nestRes.unplacedIds).toEqual([]);
    expect(nestRes.extractedParts[0]?.holes.length).toBe(2);

    // 7. DXFOUT & round-trip parseDxf verification
    const dxfText = writeDxf(cleanedDoc);
    expect(dxfText).toContain('CIRCLE');
    expect(dxfText).toContain('LWPOLYLINE');
    const roundTripped = parseDxf(dxfText, 'BracketPart.dxf');
    const rtCircles = roundTripped.entities.filter((e): e is Extract<typeof e, { type: 'circle' }> => e.type === 'circle');
    expect(rtCircles).toHaveLength(2);
    expect(rtCircles[0].radius).toBeCloseTo(8, 2);

    // 8. SVGOUT verification
    const svgText = exportDocumentToSvg(cleanedDoc);
    expect(svgText).toContain('<svg');
    expect(svgText).toContain('<circle');

    // 9. Nesting Studio external .ai loader verification
    const fakeFile = {
      name: 'BracketPart.ai',
      arrayBuffer: async () => aiBytes.buffer.slice(aiBytes.byteOffset, aiBytes.byteOffset + aiBytes.byteLength),
    } as unknown as File;
    const nestLoad = await parseExternalCadFileForNesting(fakeFile, 'mm');
    expect(nestLoad.ok).toBe(true);
    if (nestLoad.ok) {
      expect(nestLoad.originalUnits).toBe('mm');
      expect(nestLoad.doc.entities.filter((e) => e.type === 'circle')).toHaveLength(2);
    }
  });

  it('resolves /Separation spot colors (CutContour), preserves true mm stroke widths, and applies scoped Illustrator clipping masks (q ... W n ... Q)', async () => {
    const pt = (mm: number) => (mm * MM_TO_PT).toFixed(4);
    const stream = [
      // 1. Spot color stroke (/CS0 = Separation /CutContour -> red via Type 2 tint transform) with 0.567 pt (= 0.20 mm) stroke
      '/CS0 CS 1 SCN 0.567 w',
      `${pt(5)} ${pt(5)} ${pt(40)} ${pt(25)} re S`,
      // 2. Spot color fill-only shape -> MUST NOT turn into #ffffff and MUST NOT be deleted!
      '/CS0 cs 1 scn',
      `${pt(55)} ${pt(5)} ${pt(20)} ${pt(20)} re f`,
      // 3. Real Illustrator clipping mask inside q ... Q: 50x40 mm window at (10, 40) clipping a filled 100x40 mm rectangle & open horizontal line
      'q',
      `${pt(10)} ${pt(40)} ${pt(50)} ${pt(40)} re W n`,
      '0 0 1 rg',
      `${pt(0)} ${pt(40)} ${pt(100)} ${pt(40)} re f`,
      '0 0 1 RG 0.2835 w',
      `${pt(0)} ${pt(60)} m ${pt(100)} ${pt(60)} l S`,
      'Q',
    ].join('\n');

    const aiBytes = buildPdfAi([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 500 500] >>',
      '<< /Type /Page /Parent 2 0 R /Resources << /ColorSpace << /CS0 5 0 R >> >> /Contents 4 0 R >>',
      { dict: '', stream: ascii(stream) },
      '[/Separation /CutContour /DeviceCMYK 6 0 R]',
      '<< /FunctionType 2 /Domain [0 1] /C0 [0 0 0 0] /C1 [0 1 1 0] /N 1 >>',
    ]);

    const res = await importAiToCadDocument(aiBytes, 'SpotAndClip.ai');
    expect(res.vectorCount).toBe(4);

    // Spot-colored stroke & fill resolved to pure red (#ff0000), NOT white (#ffffff), with true 0.20 mm lineweight!
    const spotStroke = res.doc.entities[0];
    expect(spotStroke.color).toBe('#ff0000');
    expect(spotStroke.lineweight).toBeCloseTo(0.2, 2);
    const spotFill = res.doc.entities[1];
    expect(spotFill.color).toBe('#ff0000');

    // Clipped rectangle (was x=0..100, clipped to x=10..60 -> width 50 mm!)
    const clippedRect = res.doc.entities[2] as Extract<typeof res.doc.entities[number], { type: 'polyline' }>;
    expect(clippedRect.type).toBe('polyline');
    expect(clippedRect.closed).toBe(true);
    const xs = clippedRect.vertices.map((v) => v.x);
    expect(Math.min(...xs)).toBeCloseTo(10, 1);
    expect(Math.max(...xs)).toBeCloseTo(60, 1);

    // Clipped open line (was x=0..100, clipped to x=10..60 -> length 50 mm!)
    const clippedLine = res.doc.entities[3] as Extract<typeof res.doc.entities[number], { type: 'line' }>;
    expect(clippedLine.type).toBe('line');
    expect(Math.min(clippedLine.p1.x, clippedLine.p2.x)).toBeCloseTo(10, 1);
    expect(Math.max(clippedLine.p1.x, clippedLine.p2.x)).toBeCloseTo(60, 1);
  });

  it('handles Council R1 clipping & color-space edge cases: empty nested clip, stroked path outside clip, W vs W*, enclosed clip hole & /Separation /Lab + /Indexed', async () => {
    const pt = (mm: number) => (mm * MM_TO_PT).toFixed(4);

    // 1. Disjoint nested clipping masks -> empty clip suppresses painting (0 entities inside), Q restores
    const emptyClipStream = [
      'q',
      `${pt(0)} ${pt(0)} ${pt(10)} ${pt(10)} re W n`,
      'q',
      `${pt(20)} ${pt(20)} ${pt(10)} ${pt(10)} re W n`,
      '0 0 0 RG 0.5 w',
      `${pt(0)} ${pt(0)} m ${pt(30)} ${pt(30)} l S`,
      'Q',
      'Q',
    ].join('\n');
    const emptyClipBytes = buildPdfAi([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 300] >>',
      '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
      { dict: '', stream: ascii(emptyClipStream) },
    ]);
    expect((await importAiToCadDocument(emptyClipBytes, 'EmptyClip.ai')).vectorCount).toBe(0);

    // 2. Closed stroked rectangle surrounding a smaller clip window -> 0 visible strokes (never invents mask contour!)
    const strokeOutsideMask = [
      'q',
      `${pt(20)} ${pt(20)} ${pt(30)} ${pt(30)} re W n`,
      '0 0 0 RG 0.5 w',
      `${pt(0)} ${pt(0)} ${pt(80)} ${pt(80)} re S`,
      'Q',
    ].join('\n');
    const strokeOutsideBytes = buildPdfAi([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] >>',
      '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
      { dict: '', stream: ascii(strokeOutsideMask) },
    ]);
    expect((await importAiToCadDocument(strokeOutsideBytes, 'StrokeOutsideMask.ai')).vectorCount).toBe(0);

    // 3. W (nonzero) vs W* (even-odd) on two same-direction nested rectangles
    const mkNestedClip = (op: 'W' | 'W*') =>
      buildPdfAi([
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] >>',
        '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
        {
          dict: '',
          stream: ascii(
            [
              'q',
              `${pt(0)} ${pt(0)} ${pt(100)} ${pt(100)} re`,
              `${pt(20)} ${pt(20)} ${pt(60)} ${pt(60)} re ${op} n`,
              '0 0 0 RG 0.5 w',
              `${pt(30)} ${pt(50)} m ${pt(70)} ${pt(50)} l S`,
              'Q',
            ].join('\n'),
          ),
        },
      ]);
    expect((await importAiToCadDocument(mkNestedClip('W'), 'NonZeroClip.ai')).vectorCount).toBe(1);
    expect((await importAiToCadDocument(mkNestedClip('W*'), 'EvenOddClip.ai')).vectorCount).toBe(0);

    // 4. Filled rectangle enclosing an even-odd clip hole must preserve the clip hole (2 output loops!)
    const enclosedHoleStream = [
      'q',
      `${pt(0)} ${pt(0)} ${pt(100)} ${pt(100)} re`,
      `${pt(40)} ${pt(40)} ${pt(20)} ${pt(20)} re W* n`,
      '1 0 0 rg',
      `${pt(10)} ${pt(10)} ${pt(80)} ${pt(80)} re f`,
      'Q',
    ].join('\n');
    const enclosedHoleRes = await importAiToCadDocument(
      buildPdfAi([
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] >>',
        '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
        { dict: '', stream: ascii(enclosedHoleStream) },
      ]),
      'EnclosedClipHole.ai',
    );
    expect(enclosedHoleRes.vectorCount).toBe(2);

    // 5. /Separation with /Lab alternate space (Illustrator CC Pantone+) & /Indexed color space: fill-only shapes survive with non-white color
    const labAndIndexedStream = [
      '/CSLab cs 1 scn',
      `${pt(5)} ${pt(5)} ${pt(20)} ${pt(20)} re f`,
      '/CSIdx cs 1 scn',
      `${pt(35)} ${pt(5)} ${pt(20)} ${pt(20)} re f`,
    ].join('\n');
    const labRes = await importAiToCadDocument(
      buildPdfAi([
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 300] >>',
        '<< /Type /Page /Parent 2 0 R /Resources << /ColorSpace << /CSLab 5 0 R /CSIdx 7 0 R >> >> /Contents 4 0 R >>',
        { dict: '', stream: ascii(labAndIndexedStream) },
        '[/Separation /PANTONE#20185#20C [/Lab << /WhitePoint [0.9642 1 0.8249] >>] 6 0 R]',
        '<< /FunctionType 2 /Domain [0 1] /C0 [100 0 0] /C1 [48 75 49] /N 1 >>',
        '[/Indexed /DeviceRGB 1 <000000FF0000>]',
      ]),
      'PantoneLabAndIndexed.ai',
    );
    expect(labRes.vectorCount).toBe(2);
    expect(labRes.doc.entities[0].color).not.toBe('#ffffff');
    expect(labRes.doc.entities[1].color).not.toBe('#ffffff');
  });

  it('passes all Council R2 clipping & color-space regressions (3-level W island, CCW+CCW+CW, clipped f vs f*, explicit-l stroke wraparound, degenerate clip, direct /Lab)', async () => {
    const pt = (mm: number) => (mm * MM_TO_PT).toFixed(4);
    const ccwRect = (x: number, y: number, w: number, h: number) =>
      `${pt(x)} ${pt(y)} m ${pt(x + w)} ${pt(y)} l ${pt(x + w)} ${pt(y + h)} l ${pt(x)} ${pt(y + h)} l h`;
    const cwRect = (x: number, y: number, w: number, h: number) =>
      `${pt(x)} ${pt(y)} m ${pt(x)} ${pt(y + h)} l ${pt(x + w)} ${pt(y + h)} l ${pt(x + w)} ${pt(y)} l h`;

    // 1. 3-level W mask (CCW outer + CW hole + CCW island): island has winding +1 -> MUST remain visible (3 loops)!
    const bullseyeW = buildPdfAi([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] >>',
      '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
      {
        dict: '',
        stream: ascii(
          [
            'q',
            ccwRect(0, 0, 100, 100),
            cwRect(20, 20, 60, 60),
            ccwRect(40, 40, 20, 20),
            'W n',
            '1 0 0 rg',
            `${pt(0)} ${pt(0)} ${pt(100)} ${pt(100)} re f`,
            'Q',
          ].join('\n'),
        ),
      },
    ]);
    expect((await importAiToCadDocument(bullseyeW, 'BullseyeW.ai')).vectorCount).toBe(3);

    // 2. CCW + CCW + CW under W: inner zone has winding +1+1-1 = +1 (NOT 0!) -> line inside survives!
    const multiW = buildPdfAi([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] >>',
      '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
      {
        dict: '',
        stream: ascii(
          [
            'q',
            ccwRect(0, 0, 100, 100),
            ccwRect(10, 10, 80, 80),
            cwRect(25, 25, 50, 50),
            'W n',
            '0 0 0 RG 0.5 w',
            `${pt(35)} ${pt(50)} m ${pt(65)} ${pt(50)} l S`,
            'Q',
          ].join('\n'),
        ),
      },
    ]);
    expect((await importAiToCadDocument(multiW, 'MultiW.ai')).vectorCount).toBe(1);

    // 3. Clipped compound fills: `f` (nonzero) preserves inner same-orientation rect (1 loop), `f*` punches hole (2 loops)!
    const mkClippedCompound = (op: 'f' | 'f*') =>
      buildPdfAi([
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] >>',
        '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
        {
          dict: '',
          stream: ascii(
            [
              'q',
              `${pt(0)} ${pt(0)} ${pt(80)} ${pt(100)} re W n`,
              '1 0 0 rg',
              ccwRect(10, 10, 90, 80),
              ccwRect(25, 25, 30, 50),
              op,
              'Q',
            ].join('\n'),
          ),
        },
      ]);
    expect((await importAiToCadDocument(mkClippedCompound('f'), 'ClippedF.ai')).vectorCount).toBe(1);
    expect((await importAiToCadDocument(mkClippedCompound('f*'), 'ClippedFStar.ai')).vectorCount).toBe(2);

    // 4. Stroke clipping with explicit closing `l` preserves left edge AND stitches into 1 continuous polyline!
    const explicitLStroke = buildPdfAi([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] >>',
      '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
      {
        dict: '',
        stream: ascii(
          [
            'q',
            `${pt(0)} ${pt(0)} ${pt(50)} ${pt(100)} re W n`,
            '0 0 0 RG 0.5 w',
            `${pt(10)} ${pt(10)} m ${pt(90)} ${pt(10)} l ${pt(90)} ${pt(90)} l ${pt(10)} ${pt(90)} l ${pt(10)} ${pt(10)} l S`,
            'Q',
          ].join('\n'),
        ),
      },
    ]);
    const expRes = await importAiToCadDocument(explicitLStroke, 'ExplicitLStroke.ai');
    expect(expRes.vectorCount).toBe(1); // 1 continuous U-shaped polyline (top + left + bottom)!
    const pl = expRes.doc.entities[0] as Extract<typeof expRes.doc.entities[number], { type: 'polyline' }>;
    expect(pl.type).toBe('polyline');
    expect(pl.vertices.length).toBe(4);

    // 5. Degenerate line/zero-width clipping mask inside q..Q suppresses painting (0 entities)!
    const degenClip = buildPdfAi([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] >>',
      '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
      {
        dict: '',
        stream: ascii(
          [
            'q',
            `${pt(0)} ${pt(0)} m ${pt(100)} ${pt(0)} l W n`,
            '1 0 0 rg',
            `${pt(10)} ${pt(10)} ${pt(40)} ${pt(40)} re f`,
            'Q',
          ].join('\n'),
        ),
      },
    ]);
    expect((await importAiToCadDocument(degenClip, 'DegenClip.ai')).vectorCount).toBe(0);

    // 6. Direct [/Lab ...] color space (non-Separation) resolves to real non-white color and fill survives!
    const directLab = buildPdfAi([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 300 300] >>',
      '<< /Type /Page /Parent 2 0 R /Resources << /ColorSpace << /CSL 5 0 R >> >> /Contents 4 0 R >>',
      { dict: '', stream: ascii(`/CSL cs 48 75 49 scn ${pt(5)} ${pt(5)} ${pt(20)} ${pt(20)} re f`) },
      '[/Lab << /WhitePoint [0.9642 1 0.8249] >>]',
    ]);
    const directLabRes = await importAiToCadDocument(directLab, 'DirectLab.ai');
    expect(directLabRes.vectorCount).toBe(1);
    expect(directLabRes.doc.entities[0].color).not.toBe('#ffffff');
  });

  it('passes Council R3 self-intersecting clip & paint regression checks (bowtie W/W*, pentagram W vs W*, white-fill B, open 2-pt B, nonzero CCW+CW under clip)', async () => {
    const pt = (mm: number) => (mm * MM_TO_PT).toFixed(4);
    const polyArea = (ent: { type: string; vertices?: Array<{ x: number; y: number }> }): number => {
      if (ent.type !== 'polyline' || !ent.vertices || ent.vertices.length < 3) return 0;
      let s = 0;
      for (let i = 0; i < ent.vertices.length; i++) {
        const a = ent.vertices[i];
        const b = ent.vertices[(i + 1) % ent.vertices.length];
        s += a.x * b.y - b.x * a.y;
      }
      return Math.abs(s) * 0.5;
    };
    const totalArea = (ents: Array<{ type: string; vertices?: Array<{ x: number; y: number }> }>) =>
      ents.reduce((sum, e) => sum + polyArea(e), 0);

    // 1. Self-intersecting bowtie clip (0 algebraic signed area, 2 valid triangular lobes of 1600 mm^2 each = 3200 mm^2)
    for (const clipOp of ['W', 'W*']) {
      const bowtiePdf = buildPdfAi([
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] >>',
        '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
        {
          dict: '',
          stream: ascii(
            [
              'q',
              `${pt(10)} ${pt(10)} m ${pt(90)} ${pt(90)} l ${pt(10)} ${pt(90)} l ${pt(90)} ${pt(10)} l h ${clipOp} n`,
              '1 0 0 rg',
              `${pt(0)} ${pt(0)} ${pt(100)} ${pt(100)} re f`,
              'Q',
            ].join('\n'),
          ),
        },
      ]);
      const bowRes = await importAiToCadDocument(bowtiePdf, `Bowtie_${clipOp}.ai`);
      expect(bowRes.vectorCount).toBe(2);
      expect(totalArea(bowRes.doc.entities)).toBeCloseTo(3200, 0);
    }

    // 2. Self-overlapping 5-point pentagram clip: W (nonzero) keeps center pentagon (winding 2), W* (even-odd) drops it!
    const R = 40;
    const cx = 50;
    const cy = 50;
    const starOrder = [0, 2, 4, 1, 3];
    const starPts = starOrder.map((k) => {
      const ang = Math.PI / 2 + (k * 2 * Math.PI) / 5;
      return { x: cx + R * Math.cos(ang), y: cy + R * Math.sin(ang) };
    });
    const starPath = [
      `${pt(starPts[0].x)} ${pt(starPts[0].y)} m`,
      ...starPts.slice(1).map((p) => `${pt(p.x)} ${pt(p.y)} l`),
      'h',
    ].join(' ');
    const mkStarPdf = (clipOp: 'W' | 'W*') =>
      buildPdfAi([
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] >>',
        '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
        {
          dict: '',
          stream: ascii(
            [
              'q',
              `${starPath} ${clipOp} n`,
              '1 0 0 rg',
              `${pt(0)} ${pt(0)} ${pt(100)} ${pt(100)} re f`,
              'Q',
            ].join('\n'),
          ),
        },
      ]);
    const starNz = await importAiToCadDocument(mkStarPdf('W'), 'PentagramW.ai');
    const starEo = await importAiToCadDocument(mkStarPdf('W*'), 'PentagramWStar.ai');
    expect(starNz.vectorCount).toBe(1); // single outer star outline with filled center!
    expect(starEo.vectorCount).toBe(5); // 5 outer triangular points only!
    expect(totalArea(starNz.doc.entities)).toBeGreaterThan(totalArea(starEo.doc.entities) + 300);

    // 3. White fill + red stroke (B) under clip does NOT invent a closed rectangle along the clip edge!
    const whiteFillB = buildPdfAi([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] >>',
      '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
      {
        dict: '',
        stream: ascii(
          [
            'q',
            `${pt(0)} ${pt(0)} ${pt(80)} ${pt(100)} re W n`,
            '1 1 1 rg 1 0 0 RG 0.5 w',
            `${pt(10)} ${pt(10)} ${pt(100)} ${pt(60)} re B`,
            'Q',
          ].join('\n'),
        ),
      },
    ]);
    const wfRes = await importAiToCadDocument(whiteFillB, 'WhiteFillB.ai');
    expect(wfRes.vectorCount).toBe(1);
    const wfEnt = wfRes.doc.entities[0];
    expect(wfEnt.type).toBe('polyline');
    if (wfEnt.type === 'polyline') {
      expect(wfEnt.closed).toBe(false); // clipped open U-stroke, NOT closed mask rectangle!
    }

    // 4. Open 2-point B line under clip survives as clipped stroke!
    const openLineB = buildPdfAi([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] >>',
      '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
      {
        dict: '',
        stream: ascii(
          [
            'q',
            `${pt(0)} ${pt(0)} ${pt(50)} ${pt(50)} re W n`,
            '0 0 0 rg 1 0 0 RG 0.5 w',
            `${pt(10)} ${pt(25)} m ${pt(90)} ${pt(25)} l B`,
            'Q',
          ].join('\n'),
        ),
      },
    ]);
    const openBRes = await importAiToCadDocument(openLineB, 'OpenLineB.ai');
    expect(openBRes.vectorCount).toBe(1);
    const ln = openBRes.doc.entities[0];
    expect(ln.type).toBe('line');
    if (ln.type === 'line') {
      expect(Math.max(ln.p1.x, ln.p2.x)).toBeCloseTo(50, 1);
    }

    // 5. Nonzero f with overlapping CCW + CW squares strictly inside clip cancels overlap (area = 2000, NOT 5000)!
    const ccwSq = `${pt(10)} ${pt(10)} m ${pt(60)} ${pt(10)} l ${pt(60)} ${pt(60)} l ${pt(10)} ${pt(60)} l h`;
    const cwSq = `${pt(30)} ${pt(10)} m ${pt(30)} ${pt(60)} l ${pt(80)} ${pt(60)} l ${pt(80)} ${pt(10)} l h`;
    const overlapNz = buildPdfAi([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] >>',
      '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
      {
        dict: '',
        stream: ascii(
          [
            'q',
            `${pt(0)} ${pt(0)} ${pt(100)} ${pt(100)} re W n`,
            '1 0 0 rg',
            ccwSq,
            cwSq,
            'f',
            'Q',
          ].join('\n'),
        ),
      },
    ]);
    const overlapNzRes = await importAiToCadDocument(overlapNz, 'OverlapCcwCw.ai');
    expect(overlapNzRes.vectorCount).toBe(2);
    expect(totalArea(overlapNzRes.doc.entities)).toBeCloseTo(2000, 0);
  });

  it('passes Council R4 DCEL nested-hole, vertex-touching, collinear-overlap, 805-vertex star & mixed-B regression checks', async () => {
    const pt = (mm: number) => (mm * MM_TO_PT).toFixed(4);
    const polyPath = (pts: Array<[number, number]>) =>
      [`${pt(pts[0][0])} ${pt(pts[0][1])} m`, ...pts.slice(1).map(([x, y]) => `${pt(x)} ${pt(y)} l`), 'h'].join(' ');
    const pipPoly = (p: { x: number; y: number }, verts: Array<{ x: number; y: number }>) => {
      let inside = false;
      for (let i = 0, j = verts.length - 1; i < verts.length; j = i++) {
        const xi = verts[i].x, yi = verts[i].y, xj = verts[j].x, yj = verts[j].y;
        if ((yi > p.y) !== (yj > p.y) && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    };
    const pipEvenOdd = (p: { x: number; y: number }, ents: Array<{ type: string; vertices?: Array<{ x: number; y: number }> }>) => {
      let inside = false;
      for (const e of ents) {
        if (e.type === 'polyline' && e.vertices && e.vertices.length >= 3 && pipPoly(p, e.vertices)) inside = !inside;
      }
      return inside;
    };
    const eoArea = (ents: Array<{ type: string; vertices?: Array<{ x: number; y: number }> }>): number => {
      const polys = ents
        .filter((e): e is { type: 'polyline'; vertices: Array<{ x: number; y: number }> } => e.type === 'polyline' && (e.vertices?.length ?? 0) >= 3)
        .map((e) => {
          let s = 0;
          for (let i = 0; i < e.vertices.length; i++) {
            const a = e.vertices[i], b = e.vertices[(i + 1) % e.vertices.length];
            s += a.x * b.y - b.x * a.y;
          }
          return { verts: e.vertices, area: Math.abs(s) * 0.5 };
        });
      let total = 0;
      for (let i = 0; i < polys.length; i++) {
        let depth = 0;
        const p = polys[i].verts[0];
        for (let j = 0; j < polys.length; j++) {
          if (i !== j && polys[j].area > polys[i].area * 1.001 && pipPoly(p, polys[j].verts)) depth++;
        }
        total += depth % 2 === 0 ? polys[i].area : -polys[i].area;
      }
      return total;
    };
    const mkPdf = (ops: string) =>
      buildPdfAi([
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 400] >>',
        '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
        { dict: '', stream: ascii(ops) },
      ]);

    // 1. Bowtie (3200 mm^2) + disconnected CW inner rect [40..60, 75..85] (200 mm^2) (Sol P1-1 & Neon P1-1b): area = 3000, (50,80) excluded!
    const bow: Array<[number, number]> = [[10, 10], [90, 90], [10, 90], [90, 10]];
    const innerHole: Array<[number, number]> = [[40, 75], [40, 85], [60, 85], [60, 75]];
    for (const op of ['W', 'W*']) {
      const res = await importAiToCadDocument(
        mkPdf(`q ${polyPath(bow)} ${polyPath(innerHole)} ${op} n 1 0 0 rg ${pt(0)} ${pt(0)} ${pt(100)} ${pt(100)} re f Q`),
        `NestedHole_${op}.ai`,
      );
      expect(pipEvenOdd({ x: 50, y: 80 }, res.doc.entities)).toBe(false);
      expect(eoArea(res.doc.entities)).toBeCloseTo(3000, 0);
    }

    // 2. Outer CCW square + inner bowtie (Neon P1-1a): W -> 9100 mm^2, W* -> 8200 mm^2!
    const outerSq: Array<[number, number]> = [[0, 0], [100, 0], [100, 100], [0, 100]];
    const innerBow: Array<[number, number]> = [[20, 20], [80, 80], [20, 80], [80, 20]];
    const obW = await importAiToCadDocument(
      mkPdf(`q ${polyPath(outerSq)} ${polyPath(innerBow)} W n 1 0 0 rg ${pt(0)} ${pt(0)} ${pt(100)} ${pt(100)} re f Q`),
      'OuterSqInnerBowW.ai',
    );
    const obWStar = await importAiToCadDocument(
      mkPdf(`q ${polyPath(outerSq)} ${polyPath(innerBow)} W* n 1 0 0 rg ${pt(0)} ${pt(0)} ${pt(100)} ${pt(100)} re f Q`),
      'OuterSqInnerBowWStar.ai',
    );
    expect(eoArea(obW.doc.entities)).toBeCloseTo(9100, 0);
    expect(eoArea(obWStar.doc.entities)).toBeCloseTo(8200, 0);

    // 3. Collinear self-overlap in 1 subpath under W (Sol P1-2): area = 2400, (40,30) included!
    const collinearOverlap: Array<[number, number]> = [
      [10, 10], [50, 10], [50, 50], [10, 50], [10, 10],
      [30, 10], [70, 10], [70, 50], [30, 50], [30, 10],
    ];
    const colRes = await importAiToCadDocument(
      mkPdf(`q ${polyPath(collinearOverlap)} W n 1 0 0 rg ${pt(0)} ${pt(0)} ${pt(100)} ${pt(100)} re f Q`),
      'CollinearOverlapW.ai',
    );
    expect(pipEvenOdd({ x: 40, y: 30 }, colRes.doc.entities)).toBe(true);
    expect(eoArea(colRes.doc.entities)).toBeCloseTo(2400, 0);

    // 4. 805-vertex subdivided pentagram under W (Sol P1-3): center (50,50) included & area ~1796.1 mm^2!
    const starOrder = [0, 2, 4, 1, 3];
    const starVerts: Array<[number, number]> = starOrder.map((k) => {
      const ang = Math.PI / 2 + (k * 2 * Math.PI) / 5;
      return [50 + 40 * Math.cos(ang), 50 + 40 * Math.sin(ang)];
    });
    const denseStar: Array<[number, number]> = starVerts.flatMap((p, i) => {
      const q = starVerts[(i + 1) % 5];
      return Array.from({ length: 161 }, (_, k): [number, number] => [
        p[0] + ((q[0] - p[0]) * k) / 161,
        p[1] + ((q[1] - p[1]) * k) / 161,
      ]);
    });
    const denseStarRes = await importAiToCadDocument(
      mkPdf(`q ${polyPath(denseStar)} W n 1 0 0 rg ${pt(0)} ${pt(0)} ${pt(100)} ${pt(100)} re f Q`),
      'DenseStar805.ai',
    );
    expect(pipEvenOdd({ x: 50, y: 50 }, denseStarRes.doc.entities)).toBe(true);
    expect(eoArea(denseStarRes.doc.entities)).toBeCloseTo(1796.1, 0);

    // 5. Vertex-touching bowtie & figure-8 with zero signed area (Neon P1-2): 2 lobes, area = 3200!
    const centerBow: Array<[number, number]> = [[10, 10], [50, 50], [90, 90], [10, 90], [50, 50], [90, 10]];
    const centerBowRes = await importAiToCadDocument(
      mkPdf(`q ${polyPath(centerBow)} W n 1 0 0 rg ${pt(0)} ${pt(0)} ${pt(100)} ${pt(100)} re f Q`),
      'CenterVertexBowtie.ai',
    );
    expect(centerBowRes.vectorCount).toBe(2);
    expect(eoArea(centerBowRes.doc.entities)).toBeCloseTo(3200, 0);

    const fig8: Array<[number, number]> = [[50, 50], [10, 50], [10, 10], [50, 10], [50, 50], [50, 90], [90, 90], [90, 50]];
    const fig8Res = await importAiToCadDocument(
      mkPdf(`q ${polyPath(fig8)} W n 1 0 0 rg ${pt(0)} ${pt(0)} ${pt(100)} ${pt(100)} re f Q`),
      'Figure8.ai',
    );
    expect(fig8Res.vectorCount).toBe(2);
    expect(eoArea(fig8Res.doc.entities)).toBeCloseTo(3200, 0);

    // 6. Mixed fill+stroke B (Sol P2-2): rect + open line both survive!
    const mixedBRes = await importAiToCadDocument(
      mkPdf(`q ${pt(0)} ${pt(0)} ${pt(50)} ${pt(100)} re W n 0 0 1 rg 1 0 0 RG ${pt(10)} ${pt(10)} ${pt(80)} ${pt(20)} re ${pt(10)} ${pt(60)} m ${pt(90)} ${pt(60)} l B Q`),
      'MixedB.ai',
    );
    expect(mixedBRes.vectorCount).toBe(2);
    expect(mixedBRes.doc.entities.some((e) => e.type === 'line')).toBe(true);

    // 7. 3-pt collinear open stroke under B (Neon P2-1): survives as clipped stroke!
    const col3BRes = await importAiToCadDocument(
      mkPdf(`q ${pt(0)} ${pt(0)} ${pt(50)} ${pt(100)} re W n 0 0 0 rg 1 0 0 RG 0.5 w ${pt(10)} ${pt(25)} m ${pt(30)} ${pt(25)} l ${pt(90)} ${pt(25)} l B Q`),
      'Collinear3PtB.ai',
    );
    expect(col3BRes.vectorCount).toBe(1);

    // 7b. Unclipped 3-pt collinear open subpath inside a mixed B path with active clip (Neon R5 P2-3):
    //     must stay `closed: false` (never converted to a double-cut closed polyline)!
    const unclippedMixedB = await importAiToCadDocument(
      mkPdf(`q 0 0 300 300 re W n 1 0 0 RG 0 0 0 rg 10 10 40 40 re 80 20 m 100 20 l 120 20 l B Q`),
      'UnclippedMixed3PtB.ai',
    );
    expect(unclippedMixedB.vectorCount).toBe(2);
    const colEnt = unclippedMixedB.doc.entities.find(
      (e): e is Extract<typeof e, { type: 'polyline' }> =>
        e.type === 'polyline' && e.vertices.length === 3 && e.vertices.every((v) => Math.abs(v.y - e.vertices[0].y) < 1e-6),
    );
    expect(colEnt).toBeDefined();
    expect(colEnt!.closed).toBe(false);

    // 7c. Invisible zero-area fill-only (f / f*) collinear subpath contributes ZERO entities both unclipped & clipped (Sol R6 P2-1 / Neon R6 P2-2)!
    for (const [label, ops] of [
      ['FillOnlyUnclippedF', 'q 0 0 0 rg 10 10 40 40 re 80 20 m 100 20 l 120 20 l f Q'],
      ['FillOnlyUnclippedFStar', 'q 0 0 0 rg 10 10 40 40 re 80 20 m 100 20 l 120 20 l f* Q'],
      ['FillOnlyClippedF', 'q 0 0 300 300 re W n 0 0 0 rg 10 10 40 40 re 80 20 m 100 20 l 120 20 l f Q'],
    ] as const) {
      const fOnlyRes = await importAiToCadDocument(mkPdf(ops), `${label}.ai`);
      expect(fOnlyRes.vectorCount).toBe(1);
    }

    // 7d. Shallow cubic Bezier curve with nonzero geometric area stays closed under B both unclipped & clipped (Sol R6 P2-2)!
    for (const [label, ops] of [
      ['ShallowCurveUnclippedB', 'q 1 0 0 RG 0 0 0 rg 10 10 40 40 re 80 20 m 93.33333333333333 20.15 106.66666666666667 20.15 120 20 c B Q'],
      ['ShallowCurveClippedB', 'q 0 0 300 300 re W n 1 0 0 RG 0 0 0 rg 10 10 40 40 re 80 20 m 93.33333333333333 20.15 106.66666666666667 20.15 120 20 c B Q'],
    ] as const) {
      const shallowRes = await importAiToCadDocument(mkPdf(ops), `${label}.ai`);
      expect(shallowRes.vectorCount).toBe(2);
      const curveEnt = shallowRes.doc.entities.find((e) => e.type === 'spline' || (e.type === 'polyline' && e.vertices.length !== 4));
      expect(curveEnt).toBeDefined();
      if (curveEnt && (curveEnt.type === 'spline' || curveEnt.type === 'polyline')) {
        expect(curveEnt.closed).toBe(true);
      }
    }

    // 7e. Valid filled cubic Bezier with p2 === p0 survives (Neon R7 P1-2)!
    for (const [label, ops] of [
      ['CubicP2EqP0_F', 'q 0 0 0 rg 10 10 m 60 10 10 10 10 60 c f Q'],
      ['CubicP2EqP0_B', 'q 1 0 0 RG 0 0 0 rg 10 10 m 60 10 10 10 10 60 c B Q'],
      ['CubicP2EqP0_ClippedF', 'q 0 0 300 300 re W n 0 0 0 rg 10 10 m 60 10 10 10 10 60 c f Q'],
    ] as const) {
      const p2Res = await importAiToCadDocument(mkPdf(ops), `${label}.ai`);
      expect(p2Res.vectorCount).toBe(1);
      const ent = p2Res.doc.entities[0];
      if (ent.type === 'spline' || ent.type === 'polyline') {
        expect(ent.closed).toBe(true);
      }
    }

    // 7f. Retraced zero-area L-path under f / f* produces ZERO entities (Sol R7 P2-1)!
    for (const op of ['f', 'f*']) {
      const retraceRes = await importAiToCadDocument(
        mkPdf(`0 0 0 rg 80 20 m 100 20 l 100 40 l 100 20 l 80 20 l ${op}`),
        `RetraceL_${op}.ai`,
      );
      expect(retraceRes.vectorCount).toBe(0);
    }

    // 7g. Ultra-shallow cubic B / f outside or crossing active clip NEVER leaks unclipped geometry (Sol R7 P2-2 / Neon R7 P1-3)!
    const ultraOutB = await importAiToCadDocument(
      mkPdf('q 0 0 30 30 re W n 0 0 0 rg 1 0 0 RG 80 20 m 93.33333333333333 20.0001 106.66666666666667 20.0001 120 20 c B Q'),
      'UltraShallowOutsideB.ai',
    );
    expect(ultraOutB.vectorCount).toBe(0);

    const ultraCompoundF = await importAiToCadDocument(
      mkPdf('q 0 0 100 100 re W n 0 0 0 rg 10 10 40 40 re 200 20 m 213.3333 20.0002 226.6667 20.0002 240 20 c f Q'),
      'UltraShallowCompoundF.ai',
    );
    expect(ultraCompoundF.vectorCount).toBe(1);

    const ultraCrossB = await importAiToCadDocument(
      mkPdf('q 0 0 100 100 re W n 0 0 0 rg 1 0 0 RG 50 20 m 100 20.0002 150 20.0002 200 20 c B Q'),
      'UltraShallowCrossB.ai',
    );
    expect(ultraCrossB.vectorCount).toBeGreaterThanOrEqual(1);
    for (const e of ultraCrossB.doc.entities) {
      if (e.type === 'line') expect(Math.max(e.p1.x, e.p2.x)).toBeLessThanOrEqual(35.35);
      if (e.type === 'polyline') expect(Math.max(...e.vertices.map((v) => v.x))).toBeLessThanOrEqual(35.35);
    }

    // 7h. Visible B strokes survive under active clip even when the fill clips or cancels to empty (Neon R8 P2-3)!
    for (const dy of ['20.000001', '20.0000005']) {
      const thinStrokeB = await importAiToCadDocument(
        mkPdf(`q 0 0 100 100 re W n 0 0 0 rg 1 0 0 RG 50 20 m 100 ${dy} 150 ${dy} 200 20 c B Q`),
        `ThinStrokeB_${dy}.ai`,
      );
      expect(thinStrokeB.vectorCount).toBe(1);
    }
    const cancelFillB = await importAiToCadDocument(
      mkPdf('q 0 0 100 100 re W n 0 0 0 rg 1 0 0 RG 10 10 m 50 10 l 50 50 l 10 50 l h 10 10 m 10 50 l 50 50 l 50 10 l h B Q'),
      'CancelFillStrokedB.ai',
    );
    expect(cancelFillB.vectorCount).toBe(2);

    // 7i. Canceled-fill open L-strokes under B stay OPEN (never invent closing diagonals! Sol R9 P2-1)
    const cancelOpenB = await importAiToCadDocument(
      mkPdf('q 0 0 100 100 re W n 0 0 0 rg 1 0 0 RG 10 10 m 50 10 l 50 50 l 50 50 m 50 10 l 10 10 l B Q'),
      'CancelOpenLB.ai',
    );
    expect(cancelOpenB.vectorCount).toBe(2);
    for (const e of cancelOpenB.doc.entities) {
      expect(e.type).toBe('polyline');
      if (e.type === 'polyline') expect(e.closed).toBe(false);
    }

    // 7j. Partial fill cancellation & sub-micron curves in compound B / B* preserve ALL visible strokes (Sol R9 P2-2 / Neon R9 P2-2)
    const partialCancelB = await importAiToCadDocument(
      mkPdf('q 0 0 100 100 re W n 0 0 0 rg 1 0 0 RG 10 10 m 50 10 l 50 50 l 10 50 l h 10 10 m 10 50 l 50 50 l 50 10 l h 70 70 10 10 re B Q'),
      'PartialCancelB.ai',
    );
    expect(partialCancelB.vectorCount).toBe(3);

    const partialShallowB = await importAiToCadDocument(
      mkPdf('q 0 0 100 100 re W n 0 0 0 rg 1 0 0 RG -10 60 30 30 re 50 20 m 100 20.000001 150 20.000001 200 20 c B Q'),
      'PartialShallowB.ai',
    );
    expect(partialShallowB.vectorCount).toBe(2);

    const partialCancelBStar = await importAiToCadDocument(
      mkPdf('q 0 0 100 100 re W n 0 0 0 rg 1 0 0 RG -10 10 30 30 re 50 50 30 30 re 50 50 30 30 re B* Q'),
      'PartialCancelBStar.ai',
    );
    expect(partialCancelBStar.vectorCount).toBe(3);

    // Partial cancel where open V-stroke crosses clip edge with raw segment midpoints OUTSIDE the clip!
    const partialCancelCrossOpenB = await importAiToCadDocument(
      mkPdf('q 0 0 100 100 re W n 0 0 0 rg 1 0 0 RG 70 70 10 10 re -50 20 m 10 20 l -50 40 l -50 40 m 10 20 l -50 20 l B Q'),
      'PartialCancelCrossOpenB.ai',
    );
    expect(partialCancelCrossOpenB.vectorCount).toBe(3);
    const openClipped = partialCancelCrossOpenB.doc.entities.filter((e) => e.type === 'polyline' && !e.closed);
    expect(openClipped).toHaveLength(2);

    // 7k. Clipped compound B/B* whose cancelled subpaths' segment midpoints touch emittedLoops still preserve ALL strokes (Neon R10 P2-2)!
    for (const op of ['B', 'B*'] as const) {
      const sub2 = op === 'B' ? '20 20 m 120 120 l 20 120 l h' : '20 20 m 20 120 l 120 120 l h';
      const midTouchB = await importAiToCadDocument(
        mkPdf(`q 0 0 150 150 re W n 0 0 0 rg 1 0 0 RG 1 w 20 20 m 20 120 l 120 120 l ${sub2} 20 70 m 180 70 l 180 120 l 20 120 l h ${op} Q`),
        `MidpointTouch_${op}.ai`,
      );
      expect(midTouchB.vectorCount).toBe(3);
      const minY = Math.min(
        ...midTouchB.doc.entities.flatMap((e) =>
          e.type === 'polyline' ? e.vertices.map((v) => v.y) : e.type === 'line' ? [e.p1.y, e.p2.y] : [Infinity],
        ),
      );
      expect(minY).toBeLessThan(8); // visible strokes reaching y = 20 pt (~7.06 mm) survive!
    }

    // 8. Overlapping CCW C-shapes forming O-ring where 2*Area(hole) === Area(overlap) (Neon P2-1): normalized 4+4 O-ring!
    // Left C: outer [10..60, 10..70], cutout [30..60, 30..50] -> area = 50*60 - 30*20 = 2400
    // Right C: outer [40..90, 10..70], cutout [40..70, 30..50] -> area = 2400
    // Overlap: two 20x20 bars [40..60, 10..30] and [40..60, 50..70] -> overlap area = 800; hole [30..70, 30..50] -> 40*20 = 800
    //Wait: choose overlap = 2*hole so sumAbsArea matches:
    // Left C [10..60, 10..90] with inner notch [30..60, 40..60] (area = 4000 - 600 = 3400)
    // Right C [40..90, 10..90] with inner notch [40..70, 40..60] (area = 3400); sum raw = 6800
    // Outer union [10..90, 10..90] = 6400; inner hole [30..70, 40..60] = 800 -> sum normalized = 7200;
    // Choose x overlap = 20 ([40..60]) on height 60 (10..30 + 50..70 = 40) -> overlap = 800; hole = [30..70, 30..50] = 800 ->
    // Raw sum = 2400+2400 = 4800; Union outer [10..90, 10..70] = 4800, hole [30..70, 30..50] = 800 -> normalized sum = 5600;
    // Exact collision: overlap = 2 * hole! Left C [10..70, 10..70] notch [40..70, 30..50] (3600-600=3000),
    // Right C [30..90, 10..70] notch [30..60, 30..50] (3000); Raw sum = 6000;
    // Outer [10..90, 10..70] = 4800, hole [40..60, 30..50] = 400; wait: overlap = [30..70, 10..30]+[30..70, 50..70] = 1600, hole = 400!
    // Exact collision: overlap = 2*hole => Left [10..60, 10..70] notch [35..60, 30..50] (3000-500=2500),
    // Right [40..90, 10..70] notch [40..65, 30..50] (2500); Raw sum = 5000;
    // Outer [10..90, 10..70] = 4800, hole [35..65, 30..50] = 600; wait: make hole = 400, overlap = 800:
    // Left [10..60, 10..70] notch [40..60, 30..50] (3000-400=2600), Right [40..90, 10..70] notch [40..60, 30..50] -> overlap=800, hole=400!
    // Raw sum = 2600 + 2600 = 5200; Normalized sum = 4800 + 400 = 5200!! EXACT SUM COLLISION!
    const leftC: Array<[number, number]> = [[10, 10], [60, 10], [60, 30], [40, 30], [40, 50], [60, 50], [60, 70], [10, 70]];
    const rightC: Array<[number, number]> = [[40, 10], [90, 10], [90, 70], [40, 70], [40, 50], [60, 50], [60, 30], [40, 30]];
    const oRingRes = await importAiToCadDocument(
      mkPdf(`q ${pt(0)} ${pt(0)} ${pt(100)} ${pt(100)} re W n 1 0 0 rg ${polyPath(leftC)} ${polyPath(rightC)} f Q`),
      'ORingSumCollision.ai',
    );
    expect(oRingRes.vectorCount).toBe(2);
    const vertCounts = oRingRes.doc.entities
      .filter((e): e is Extract<typeof e, { type: 'polyline' }> => e.type === 'polyline')
      .map((e) => e.vertices.length)
      .sort((a, b) => a - b);
    expect(vertCounts).toEqual([4, 4]); // normalized O-ring rectangles, NOT raw 8-vertex C-shapes!

    // 9. Standard PostScript color operators (`setrgbcolor`, `setgray`, `setcmykcolor`) update BOTH fill & stroke color (Sol R12 P2-2)!
    const psColorAi = ascii([
      '%!PS-Adobe-3.0',
      '%%BoundingBox: 0 0 100 100',
      '0 0 1 setrgbcolor',
      '10 10 m 90 10 l 90 90 l 10 90 l s',
      '1 0 0 0 setcmykcolor',
      '15 15 m 40 15 l 40 40 l 15 40 l s',
      '0.5 setgray',
      '50 50 m 80 50 l 80 80 l 50 80 l s',
      '%%EOF',
    ].join('\n'));
    const psColorRes = await importAiToCadDocument(psColorAi, 'PsColors.ai');
    expect(psColorRes.vectorCount).toBe(3);
    expect(psColorRes.doc.entities[0].color).toBe('#0000ff');
    expect(psColorRes.doc.entities[1].color).toBe('#00ffff');
    expect(psColorRes.doc.entities[2].color).toBe('#808080');

    // 10. Legacy PostScript `.ai` open stroke with Illustrator default white fill (`1 g ... B`) stays OPEN (Neon R13 P2-4)!
    const psWhiteFillOpenAi = ascii([
      '%!PS-Adobe-3.0',
      '%%BoundingBox: 0 0 200 200',
      '1 g 1 0 0 RG',
      '10 100 m 100 100 l 100 130 l B',
      '%%EOF',
    ].join('\n'));
    const psWhiteFillRes = await importAiToCadDocument(psWhiteFillOpenAi, 'PsWhiteFillOpenB.ai');
    expect(psWhiteFillRes.vectorCount).toBe(1);
    expect(psWhiteFillRes.doc.entities[0].type).toBe('polyline');
    if (psWhiteFillRes.doc.entities[0].type === 'polyline') {
      expect(psWhiteFillRes.doc.entities[0].closed).toBe(false);
    }
  });
});
