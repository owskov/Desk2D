import { describe, expect, it } from 'vitest';
import {
  applyPreflightFix,
  createBlankDocument,
  getPreExportCheck,
  makeBaseProps,
  sheetPrintsNothing,
  type CadDocument,
  type CadEntity,
  type LayoutConfig,
  type PaperSizeName,
  type PaperViewport,
} from '@core/index';
import { checkDimLegibility, plotScalesForLayout } from '@core/dimLegibility';
import {
  computeViewportModelTransform,
  normalizeViewportTwistRad,
  viewportModelToPaperMm,
} from '@core/paperSheet';
import {
  fitSheetViewportsToPaper,
  inspectLayoutViewports,
  inspectSingleViewport,
  resolveModelPlotLayout,
} from '@core/viewportSheetCheck';
import type { Point2D } from '@geom/index';
import { exportMultiLayoutPdf } from './multiPagePdf';
import { exportDocumentToPdf } from './pdfExporter';

const PT = 72 / 25.4;
const DEG = Math.PI / 180;
const MARK_A = '#ff00ff';
const MARK_B = '#00aa55';

const hexOf = (rgb: string) =>
  '#' +
  rgb
    .split(',')
    .map((v) => Number(v).toString(16).padStart(2, '0'))
    .join('');

interface RecordedStroke {
  color: string;
  pts: Point2D[];
}

/** Extract stroked paths from a PDF page content stream, in sheet mm (+Y up). */
function inspectPdfPageStrokes(bytes: Uint8Array, pageIndex = 0): RecordedStroke[] {
  const raw = new TextDecoder('latin1').decode(bytes);
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)]
    .map((s) => s[1])
    .filter((s) => / [ml]\b|BT\b/.test(s));
  const stream = streams[pageIndex] ?? '';
  const toks =
    stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
  const strokes: RecordedStroke[] = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const st: Array<{ ctm: number[]; s: string }> = [];
  let path: Point2D[][] = [];
  let num: number[] = [];
  let stroke = '0,0,0';
  const mul = (a: number[], b: number[]) => [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
  const P = (x: number, y: number): Point2D => ({
    x: (ctm[0] * x + ctm[2] * y + ctm[4]) / PT,
    y: (ctm[1] * x + ctm[3] * y + ctm[5]) / PT,
  });
  for (const t of toks) {
    if (/^-?[\d.]+$/.test(t)) {
      num.push(Number(t));
      continue;
    }
    if (t.startsWith('(') && t.endsWith(')')) continue;
    switch (t) {
      case 'q':
        st.push({ ctm: [...ctm], s: stroke });
        break;
      case 'Q': {
        const s = st.pop();
        if (s) {
          ctm = s.ctm;
          stroke = s.s;
        }
        break;
      }
      case 'cm': {
        const [a, b, c, d, e, f] = num.slice(-6);
        ctm = mul(ctm, [a, b, c, d, e, f]);
        break;
      }
      case 'RG':
        stroke = num
          .slice(-3)
          .map((v) => Math.round(v * 255))
          .join(',');
        break;
      case 'm':
        path.push([P(num[num.length - 2], num[num.length - 1])]);
        break;
      case 'l':
      case 'c':
        path[path.length - 1]?.push(P(num[num.length - 2], num[num.length - 1]));
        break;
      case 'S':
      case 's':
      case 'B':
        strokes.push(...path.filter((p) => p.length > 1).map((pts) => ({ color: hexOf(stroke), pts })));
        path = [];
        break;
      case 'n':
      case 'f':
      case 'f*':
        path = [];
        break;
    }
    num = [];
  }
  return strokes;
}

function makeLayout(
  viewports: PaperViewport[],
  paperSize: PaperSizeName = 'A3',
  orientation: 'landscape' | 'portrait' = 'landscape',
): LayoutConfig {
  return {
    id: 'layout-rot-check',
    name: `Sheet (${paperSize})`,
    paperSize,
    orientation,
    scale: 0,
    monochrome: false,
    showTitleBlock: false,
    title: 'Rotated VP Check',
    author: '',
    drawingNumber: '',
    revision: '',
    viewports,
  };
}

function makeLine(doc: CadDocument, id: string, p1: Point2D, p2: Point2D, color = MARK_A, layer = '0'): CadEntity {
  return { ...makeBaseProps(doc), id, layer, color, type: 'line', p1, p2 } as CadEntity;
}

function makeDim(
  doc: CadDocument,
  id: string,
  p1: Point2D,
  p2: Point2D,
  textPos: Point2D,
  layer = '0',
): CadEntity {
  return {
    ...makeBaseProps(doc),
    id,
    layer,
    type: 'dimension',
    dimType: 'linear',
    p1,
    p2,
    textPos,
  } as CadEntity;
}

describe('drejet-visningsfelt-01 · rotated & clipped sheet viewport checks, callers and PDF parity', () => {
  it.each([0, 30, 90, 180])(
    'accepts a valid %d° rotated viewport across inspect, resolveModelPlotLayout, PREEXPORTAUDIT, dimLegibility and PDF/Publish',
    (deg) => {
      const twistRad = normalizeViewportTwistRad(deg * DEG);
      const doc = createBlankDocument(`Rot${deg}`, 'mm');
      const scale = 50;
      // Place a 500 mm line at model offset along the viewport's rotated +X axis (paper +70 mm from center).
      // At 90° this sits at model (0, -3500) -> (0, -4000) which is well outside the unrotated half-height (2000)!
      // At 30° with a 200x60 mm frame (unrotated half-height 1500), paper (+70, 0) maps to model (+3031, -1750) — also outside unrotated half-height!
      const c = Math.cos(twistRad);
      const s = Math.sin(twistRad);
      const paperToModelOffset = (pxMm: number, pyMm: number): Point2D => ({
        x: (pxMm * c + pyMm * s) * scale,
        y: (-pxMm * s + pyMm * c) * scale,
      });
      const p1 = paperToModelOffset(70, 0);
      const p2 = paperToModelOffset(80, 0);
      const textPos = paperToModelOffset(75, -10);

      doc.entities = [
        makeLine(doc, 'm1', p1, p2, MARK_A),
        // ISO-25 default textHeight=10 -> 0.2 mm at 1:50 (must trigger dimLegibility warning!)
        makeDim(doc, 'd1', p1, p2, textPos),
      ];

      const vp: PaperViewport = {
        id: `vp-${deg}`,
        x: 60,
        y: 80,
        width: 200,
        height: 60,
        camera: { x: 0, y: 0, zoom: 1 },
        scale,
        ...(twistRad !== 0 ? { viewTwistAngle: twistRad } : {}),
        locked: false,
        frozenLayers: [],
      };
      const layout = makeLayout([vp], 'A3', 'landscape');
      doc.layouts = [layout];

      // 1) Viewport check accepts the rotated viewport
      expect(inspectSingleViewport(doc, layout, vp)).toEqual([]);
      const check = inspectLayoutViewports(doc, layout);
      expect(check.hasIssue).toBe(false);
      expect(check.allBad).toBe(false);

      // 2) resolveModelPlotLayout from Model Space keeps the sheet's rotated viewport
      expect(resolveModelPlotLayout(doc, layout, true)).toBe(layout);

      // 3) PREEXPORTAUDIT reports 0 sheet viewport issues
      const precheck = getPreExportCheck(doc, 'en');
      expect(precheck.find((cat) => cat.key === 'sheetViewports')?.count).toBe(0);

      // 4) plotScalesForLayout & checkDimLegibility inspect the rotated viewport's scale
      expect(plotScalesForLayout(doc, layout)).toEqual([{ scale: 50, estimated: false }]);
      const dimRes = checkDimLegibility(doc, layout);
      expect(dimRes).not.toBeNull();
      expect(dimRes!.scale).toBe(50);

      // 5) Publish & Plot PDF produce the exact scale and position on paper
      expect(sheetPrintsNothing(doc, layout)).toBe(false);
      const t = computeViewportModelTransform(vp, 'mm');
      const expP1 = viewportModelToPaperMm(p1, t);
      const expP2 = viewportModelToPaperMm(p2, t);
      const expectedLenMm = Math.hypot(expP2.x - expP1.x, expP2.y - expP1.y);
      expect(expectedLenMm).toBeCloseTo(10, 5); // 500 mm / 50 = 10 mm on paper

      for (const bytes of [exportDocumentToPdf(doc, layout), exportMultiLayoutPdf(doc, [layout.id])]) {
        const mark = inspectPdfPageStrokes(bytes).find((st) => st.color === MARK_A);
        expect(mark).toBeDefined();
        expect(Math.hypot(mark!.pts[0].x - expP1.x, mark!.pts[0].y - expP1.y)).toBeLessThan(0.1);
        expect(Math.hypot(mark!.pts[1].x - expP2.x, mark!.pts[1].y - expP2.y)).toBeLessThan(0.1);
        const actualLenMm = Math.hypot(mark!.pts[1].x - mark!.pts[0].x, mark!.pts[1].y - mark!.pts[0].y);
        expect(actualLenMm).toBeCloseTo(10, 1);
      }
    },
  );

  it('handles non-rectangular / clipped viewports (clipPolygon) with 180° and 90° rotation', () => {
    const doc = createBlankDocument('ClipRot', 'mm');
    // Line at model (-60, 0) -> (-40, 0). At 180° around (0,0) this maps to paper (+60, 0) -> (+40, 0) from vp center.
    doc.entities = [makeLine(doc, 'l1', { x: -60, y: 0 }, { x: -40, y: 0 }, MARK_A)];

    // Polygonal (trapezoidal) clipPolygon covering ONLY the right half of the 200x100 viewport (paper X in [160..260])
    const rightHalfClip: Point2D[] = [
      { x: 165, y: 60 },
      { x: 255, y: 65 },
      { x: 250, y: 155 },
      { x: 165, y: 150 },
    ];
    const vpHit: PaperViewport = {
      id: 'vp-clip-hit',
      x: 60,
      y: 60,
      width: 200,
      height: 100,
      camera: { x: 0, y: 0, zoom: 1 },
      scale: 1,
      viewTwistAngle: Math.PI, // 180°: model (-60..-40, 0) -> paper center (160,110) + (+60..+40, 0) = (220..200, 110) -> INSIDE rightHalfClip!
      locked: false,
      frozenLayers: [],
      clipPolygon: rightHalfClip,
    };
    const layHit = makeLayout([vpHit]);
    expect(inspectSingleViewport(doc, layHit, vpHit)).toEqual([]);

    // Same clipPolygon at 0°: model (-60..-40, 0) maps to paper (100..120, 110) -> OUTSIDE rightHalfClip (even though inside rect)!
    const vpMiss: PaperViewport = { ...vpHit, id: 'vp-clip-miss', viewTwistAngle: undefined };
    const layMiss = makeLayout([vpMiss]);
    expect(inspectSingleViewport(doc, layMiss, vpMiss)).toContain('empty');

    // Tiny polygonal clipPolygon inside a normal rect must be flagged as tiny
    const tinyClip: Point2D[] = [
      { x: 150, y: 105 },
      { x: 160, y: 105 },
      { x: 155, y: 112 },
    ];
    const vpTinyClip: PaperViewport = { ...vpHit, id: 'vp-clip-tiny', clipPolygon: tinyClip };
    expect(inspectSingleViewport(doc, makeLayout([vpTinyClip]), vpTinyClip)).toContain('tiny');

    // Off-paper clipPolygon (rect overlaps paper slightly, clipPolygon lies completely outside paper)
    const offClip: Point2D[] = [
      { x: 430, y: 60 },
      { x: 520, y: 60 },
      { x: 520, y: 160 },
      { x: 430, y: 160 },
    ];
    const vpOffClip: PaperViewport = {
      ...vpHit,
      id: 'vp-clip-off',
      x: 360,
      y: 60,
      width: 180,
      height: 100,
      clipPolygon: offClip,
    };
    expect(inspectSingleViewport(doc, makeLayout([vpOffClip]), vpOffClip)).toContain('outside');

    // Clipped rotated FIT viewport whose clipPolygon cuts away all geometry: flagged empty and fixed keeping twist
    const vpFitMiss: PaperViewport = {
      id: 'vp-fit-clip-miss',
      x: 60,
      y: 60,
      width: 200,
      height: 100,
      camera: { x: -50, y: 0, zoom: 1 },
      scale: 0,
      viewTwistAngle: Math.PI / 2,
      locked: false,
      frozenLayers: [],
      // Small corner triangle far from the FIT-centered 20 mm line
      clipPolygon: [
        { x: 60, y: 60 },
        { x: 120, y: 60 },
        { x: 60, y: 120 },
      ],
    };
    const layFitMiss = makeLayout([vpFitMiss]);
    expect(inspectSingleViewport(doc, layFitMiss, vpFitMiss)).toContain('empty');
    const fixedFit = fitSheetViewportsToPaper(doc, layFitMiss);
    expect(inspectLayoutViewports(doc, fixedFit).hasIssue).toBe(false);
    expect(fixedFit.viewports![0].viewTwistAngle).toBeCloseTo(Math.PI / 2, 6);
  });

  it('handles drawings far from origin (UTM-like coordinates) for rotated viewports and PDF placement', () => {
    const OX = 500_000;
    const OY = 6_200_000;
    const doc = createBlankDocument('FarOrigin', 'mm');
    const p1 = { x: OX, y: OY + 80 };
    const p2 = { x: OX + 20, y: OY + 80 };
    doc.entities = [makeLine(doc, 'utm1', p1, p2, MARK_A)];

    const vp: PaperViewport = {
      id: 'vp-utm-90',
      x: 80,
      y: 80,
      width: 200,
      height: 80,
      camera: { x: OX, y: OY, zoom: 1 },
      scale: 1,
      viewTwistAngle: Math.PI / 2,
      locked: false,
      frozenLayers: [],
    };
    const layout = makeLayout([vp]);
    doc.layouts = [layout];

    expect(inspectLayoutViewports(doc, layout).hasIssue).toBe(false);
    expect(resolveModelPlotLayout(doc, layout, true)).toBe(layout);
    expect(plotScalesForLayout(doc, layout)).toEqual([{ scale: 1, estimated: false }]);

    // Verify PDF coordinates and length
    const t = computeViewportModelTransform(vp, 'mm');
    const expP1 = viewportModelToPaperMm(p1, t);
    const expP2 = viewportModelToPaperMm(p2, t);
    const mark = inspectPdfPageStrokes(exportDocumentToPdf(doc, layout)).find((st) => st.color === MARK_A);
    expect(mark).toBeDefined();
    expect(Math.hypot(mark!.pts[0].x - expP1.x, mark!.pts[0].y - expP1.y)).toBeLessThan(0.1);
    expect(Math.hypot(mark!.pts[1].x - expP2.x, mark!.pts[1].y - expP2.y)).toBeLessThan(0.1);

    // Truly empty rotated viewport far from origin (line at OX+80, OY is outside rotated height 80 at 90°)
    const emptyDoc = createBlankDocument('FarOriginEmpty', 'mm');
    emptyDoc.entities = [makeLine(emptyDoc, 'utm-out', { x: OX + 80, y: OY }, { x: OX + 90, y: OY }, MARK_A)];
    expect(inspectSingleViewport(emptyDoc, layout, vp)).toContain('empty');
  });

  it('still detects truly empty and off-paper rotated viewports, and Fit view to sheet preserves viewTwistAngle', () => {
    // 1) 90° viewport (200x80, scale 1) with line at (80, 0)-(90, 0): inside unrotated X (100), but OUTSIDE rotated Y (40)!
    const doc90 = createBlankDocument('Empty90', 'mm');
    doc90.entities = [makeLine(doc90, 'out90', { x: 80, y: 0 }, { x: 90, y: 0 }, MARK_A)];
    const vp90: PaperViewport = {
      id: 'vp-empty-90',
      x: 60,
      y: 80,
      width: 200,
      height: 80,
      camera: { x: 0, y: 0, zoom: 1 },
      scale: 1,
      viewTwistAngle: Math.PI / 2,
      locked: false,
      frozenLayers: [],
    };
    const lay90 = makeLayout([vp90]);
    doc90.layouts = [lay90];

    expect(inspectSingleViewport(doc90, lay90, vp90)).toContain('empty');
    expect(resolveModelPlotLayout(doc90, lay90, true).viewports).toBeUndefined();
    expect(getPreExportCheck(doc90, 'en').find((c) => c.key === 'sheetViewports')?.count).toBe(1);

    // 2) 30° viewport (200x40, scale 1) with line at (70, 50)-(80, 50): inside axis-aligned cull box, but OUTSIDE rotated rect!
    const doc30 = createBlankDocument('Empty30', 'mm');
    doc30.entities = [makeLine(doc30, 'out30', { x: 70, y: 50 }, { x: 80, y: 50 }, MARK_A)];
    const vp30: PaperViewport = {
      id: 'vp-empty-30',
      x: 60,
      y: 100,
      width: 200,
      height: 40,
      camera: { x: 0, y: 0, zoom: 1 },
      scale: 1,
      viewTwistAngle: 30 * DEG,
      locked: false,
      frozenLayers: [],
    };
    const lay30 = makeLayout([vp30]);
    expect(inspectSingleViewport(doc30, lay30, vp30)).toContain('empty');

    // 3) Off-paper rotated viewport
    const vpOff: PaperViewport = { ...vp90, id: 'vp-off-90', x: 500, y: 400 };
    const layOff = makeLayout([vpOff]);
    expect(inspectSingleViewport(doc90, layOff, vpOff)).toContain('outside');

    // 4) Fit view to sheet preserves viewTwistAngle on both empty and off-paper rotated viewports
    const fixed90 = fitSheetViewportsToPaper(doc90, lay90);
    expect(inspectLayoutViewports(doc90, fixed90).hasIssue).toBe(false);
    expect(fixed90.viewports![0].viewTwistAngle).toBeCloseTo(Math.PI / 2, 6);
    // Empty-only viewport that already fits on the paper keeps its sheet frame too
    expect(fixed90.viewports![0].x).toBe(vp90.x);
    expect(fixed90.viewports![0].y).toBe(vp90.y);
    expect(fixed90.viewports![0].width).toBe(vp90.width);
    expect(fixed90.viewports![0].height).toBe(vp90.height);

    // PDF exported from the fitted rotated viewport still draws the line rotated 90° (vertical on paper)
    const fittedMark = inspectPdfPageStrokes(exportDocumentToPdf(doc90, fixed90)).find((st) => st.color === MARK_A);
    expect(fittedMark).toBeDefined();
    expect(Math.abs(fittedMark!.pts[1].x - fittedMark!.pts[0].x)).toBeLessThan(0.1);
    expect(Math.abs(fittedMark!.pts[1].y - fittedMark!.pts[0].y)).toBeGreaterThan(5);

    const fixedOff = fitSheetViewportsToPaper(doc90, layOff);
    expect(inspectLayoutViewports(doc90, fixedOff).hasIssue).toBe(false);
    expect(fixedOff.viewports![0].viewTwistAngle).toBeCloseTo(Math.PI / 2, 6);

    // Pre-Export Check 1-click fix also preserves viewTwistAngle
    const preFixed = applyPreflightFix(doc90, 'fitSheetViewports');
    expect(preFixed.changed).toBe(1);
    expect(preFixed.doc.layouts[0].viewports![0].viewTwistAngle).toBeCloseTo(Math.PI / 2, 6);
    expect(getPreExportCheck(preFixed.doc, 'en').find((c) => c.key === 'sheetViewports')?.count).toBe(0);
  });

  it('supports two viewports on one sheet with different rotations (both valid, and one valid + one empty)', () => {
    const doc = createBlankDocument('TwoRotVps', 'mm');
    // Part A for 30° viewport centered at (0, 0), scale 10: paper (+75, 0) -> model (+649.5, -375)
    const pA1 = { x: 750 * Math.cos(30 * DEG), y: -750 * Math.sin(30 * DEG) };
    const pA2 = { x: 850 * Math.cos(30 * DEG), y: -850 * Math.sin(30 * DEG) };
    // Part B for 90° viewport centered at (5000, 0), scale 50: paper (-70, 0) -> model (5000, 3500)
    const pB1 = { x: 5000, y: 3500 };
    const pB2 = { x: 5500, y: 3500 };
    doc.entities = [
      makeLine(doc, 'a1', pA1, pA2, MARK_A),
      makeLine(doc, 'b1', pB1, pB2, MARK_B),
      makeDim(doc, 'dimB', pB1, pB2, { x: 5250, y: 3300 }),
    ];

    const vp1: PaperViewport = {
      id: 'vp-30',
      x: 20,
      y: 160,
      width: 180,
      height: 60,
      camera: { x: 0, y: 0, zoom: 1 },
      scale: 10,
      viewTwistAngle: 30 * DEG,
      locked: false,
      frozenLayers: [],
    };
    const vp2: PaperViewport = {
      id: 'vp-90',
      x: 220,
      y: 160,
      width: 180,
      height: 60,
      camera: { x: 5000, y: 0, zoom: 1 },
      scale: 50,
      viewTwistAngle: 90 * DEG,
      locked: false,
      frozenLayers: [],
    };
    const layout = makeLayout([vp1, vp2]);
    doc.layouts = [layout];

    // Both valid
    const check = inspectLayoutViewports(doc, layout);
    expect(check.hasIssue).toBe(false);
    expect(check.allBad).toBe(false);
    expect(resolveModelPlotLayout(doc, layout, true)).toBe(layout);
    expect(plotScalesForLayout(doc, layout)).toEqual([
      { scale: 10, estimated: false },
      { scale: 50, estimated: false },
    ]);
    expect(checkDimLegibility(doc, layout)?.scale).toBe(50);

    // Publish & Plot PDF draw both marks at their exact rotated positions & scales
    const t1 = computeViewportModelTransform(vp1, 'mm');
    const t2 = computeViewportModelTransform(vp2, 'mm');
    const expA1 = viewportModelToPaperMm(pA1, t1);
    const expA2 = viewportModelToPaperMm(pA2, t1);
    const expB1 = viewportModelToPaperMm(pB1, t2);
    const expB2 = viewportModelToPaperMm(pB2, t2);
    const strokes = inspectPdfPageStrokes(exportMultiLayoutPdf(doc, [layout.id]));
    const sA = strokes.find((st) => st.color === MARK_A);
    const sB = strokes.find((st) => st.color === MARK_B);
    expect(sA).toBeDefined();
    expect(sB).toBeDefined();
    expect(Math.hypot(sA!.pts[0].x - expA1.x, sA!.pts[0].y - expA1.y)).toBeLessThan(0.1);
    expect(Math.hypot(sA!.pts[1].x - expA2.x, sA!.pts[1].y - expA2.y)).toBeLessThan(0.1);
    expect(Math.hypot(sB!.pts[0].x - expB1.x, sB!.pts[0].y - expB1.y)).toBeLessThan(0.1);
    expect(Math.hypot(sB!.pts[1].x - expB2.x, sB!.pts[1].y - expB2.y)).toBeLessThan(0.1);

    // Now make vp2 empty (camera far away): vp1 stays valid and untouched by Fit view to sheet!
    const vp2Empty: PaperViewport = { ...vp2, camera: { x: 99999, y: 99999, zoom: 1 } };
    const mixedLayout = makeLayout([vp1, vp2Empty]);
    const mixedCheck = inspectLayoutViewports(doc, mixedLayout);
    expect(mixedCheck.hasIssue).toBe(true);
    expect(mixedCheck.allBad).toBe(false);
    expect(mixedCheck.badViewportIds).toEqual(['vp-90']);
    expect(resolveModelPlotLayout(doc, mixedLayout, true)).toBe(mixedLayout);
    expect(plotScalesForLayout(doc, mixedLayout)).toEqual([{ scale: 10, estimated: false }]);

    const fixedMixed = fitSheetViewportsToPaper(doc, mixedLayout);
    expect(inspectLayoutViewports(doc, fixedMixed).hasIssue).toBe(false);
    // Good vp1 must stay completely untouched!
    expect(fixedMixed.viewports![0]).toEqual(vp1);
    // Fixed vp2 must preserve its 90° twist angle!
    expect(fixedMixed.viewports![1].viewTwistAngle).toBeCloseTo(90 * DEG, 6);
  });

  it('respects frozen layers and viewport layerOverrides in rotated viewports', () => {
    const base = createBlankDocument('RotFrozen', 'mm');
    const doc: CadDocument = {
      ...base,
      layers: [
        ...base.layers,
        {
          name: 'INSIDE_FROZEN',
          color: '#ff00ff',
          visible: true,
          frozen: false,
          locked: false,
          printable: true,
          lineweight: 0.25,
          linetype: 'CONTINUOUS',
        },
        {
          name: 'KEEP',
          color: '#00aa55',
          visible: true,
          frozen: false,
          locked: false,
          printable: true,
          lineweight: 0.25,
          linetype: 'CONTINUOUS',
        },
      ],
      entities: [
        // Inside 90° viewport (200x80 at (0,0), scale 1):
        makeLine(base, 'in-frz', { x: 0, y: 80 }, { x: 10, y: 80 }, MARK_A, 'INSIDE_FROZEN'),
        // Outside 90° viewport (at (80,0)):
        makeLine(base, 'out-keep', { x: 80, y: 0 }, { x: 90, y: 0 }, MARK_B, 'KEEP'),
      ],
    };

    const vp: PaperViewport = {
      id: 'vp-frz-90',
      x: 60,
      y: 80,
      width: 200,
      height: 80,
      camera: { x: 0, y: 0, zoom: 1 },
      scale: 1,
      viewTwistAngle: Math.PI / 2,
      locked: false,
      frozenLayers: ['INSIDE_FROZEN'],
    };
    const lay = makeLayout([vp]);
    // Because INSIDE_FROZEN is frozen in vp, only out-keep prints — and out-keep is outside the 90° frame!
    expect(inspectSingleViewport(doc, lay, vp)).toContain('empty');

    // Unfreeze INSIDE_FROZEN -> now visible in the 90° frame!
    const vpUnfrozen: PaperViewport = { ...vp, frozenLayers: [] };
    expect(inspectSingleViewport(doc, lay, vpUnfrozen)).toEqual([]);

    // Hide all printable layers via layerOverrides.visible = false -> empty AND sheetPrintsNothing = true,
    // and Fit view to sheet clears hidden override while keeping 90° twist.
    const vpOverrideHidden: PaperViewport = {
      ...vp,
      frozenLayers: [],
      layerOverrides: { INSIDE_FROZEN: { visible: false }, KEEP: { visible: false } },
    };
    const layOv = makeLayout([vpOverrideHidden]);
    expect(inspectSingleViewport(doc, layOv, vpOverrideHidden)).toContain('empty');
    expect(sheetPrintsNothing(doc, layOv)).toBe(true);
    const fixedOv = fitSheetViewportsToPaper(doc, layOv);
    expect(inspectLayoutViewports(doc, fixedOv).hasIssue).toBe(false);
    expect(fixedOv.viewports![0].viewTwistAngle).toBeCloseTo(Math.PI / 2, 6);
  });

  it('handles inch drawings on imperial paper (Letter and ArchD) with exact PDF scale and placement', () => {
    const doc = createBlankDocument('InchRot', 'in');
    // 1:10 scale in inches: 1 in = 2.54 mm on paper.
    // Viewport 200x80 mm rotated 90° around (0,0): covers +-100 mm along paper-X (= model-Y => +-39.37 in)
    // and +-40 mm along paper-Y (= model-X => +-15.75 in).
    // Line (0, 30 in) -> (4, 30 in) maps to paper (-76.2 mm, 0) -> (-76.2 mm, +10.16 mm) => INSIDE at 90°, OUTSIDE at 0°!
    const p1 = { x: 0, y: 30 };
    const p2 = { x: 4, y: 30 };
    doc.entities = [
      makeLine(doc, 'in1', p1, p2, MARK_A),
      // ANSI-IN default textHeight = 0.125 in = 3.175 mm -> at 1:10 prints 0.3175 mm (< 1.8 mm -> dimLegibility must warn!)
      makeDim(doc, 'ind1', p1, p2, { x: 2, y: 28 }),
    ];

    const vpLetter: PaperViewport = {
      id: 'vp-letter-90',
      x: 40,
      y: 68,
      width: 200,
      height: 80,
      camera: { x: 0, y: 0, zoom: 1 },
      scale: 10,
      viewTwistAngle: Math.PI / 2,
      locked: false,
      frozenLayers: [],
    };
    const layLetter = makeLayout([vpLetter], 'Letter', 'landscape');
    doc.layouts = [layLetter];

    expect(inspectSingleViewport(doc, layLetter, vpLetter)).toEqual([]);
    expect(resolveModelPlotLayout(doc, layLetter, true)).toBe(layLetter);
    expect(plotScalesForLayout(doc, layLetter)).toEqual([{ scale: 10, estimated: false }]);
    const dimCheck = checkDimLegibility(doc, layLetter);
    expect(dimCheck).not.toBeNull();
    expect(dimCheck!.scale).toBe(10);

    // Exact scale & position in both Plot PDF and Publish PDF
    const t = computeViewportModelTransform(vpLetter, 'in');
    const expP1 = viewportModelToPaperMm(p1, t);
    const expP2 = viewportModelToPaperMm(p2, t);
    expect(Math.hypot(expP2.x - expP1.x, expP2.y - expP1.y)).toBeCloseTo(10.16, 4); // 4 in * 25.4 / 10

    for (const bytes of [exportDocumentToPdf(doc, layLetter), exportMultiLayoutPdf(doc, [layLetter.id])]) {
      const mark = inspectPdfPageStrokes(bytes).find((st) => st.color === MARK_A);
      expect(mark).toBeDefined();
      expect(Math.hypot(mark!.pts[0].x - expP1.x, mark!.pts[0].y - expP1.y)).toBeLessThan(0.1);
      expect(Math.hypot(mark!.pts[1].x - expP2.x, mark!.pts[1].y - expP2.y)).toBeLessThan(0.1);
      const pdfLenMm = Math.hypot(mark!.pts[1].x - mark!.pts[0].x, mark!.pts[1].y - mark!.pts[0].y);
      expect(pdfLenMm).toBeCloseTo(10.16, 1);
    }

    // Truly empty rotated viewport on ArchD (line at (30 in, 0) -> (34 in, 0) maps to paper Y = +76.2 mm > 40 mm!)
    const emptyInDoc = createBlankDocument('InchRotEmpty', 'in');
    emptyInDoc.entities = [makeLine(emptyInDoc, 'in-out', { x: 30, y: 0 }, { x: 34, y: 0 }, MARK_A)];
    const layArchD = makeLayout([{ ...vpLetter, id: 'vp-archd-90', x: 100, y: 100 }], 'ArchD', 'landscape');
    expect(inspectSingleViewport(emptyInDoc, layArchD, layArchD.viewports![0])).toContain('empty');
  });

  it('handles concave L-shaped clipPolygon at 90° and viewport-frozen XREF layers', () => {
    // Concave L-shaped clipPolygon inside [60..260] x [60..160]:
    // Bottom bar [60..260] x [60..100] + left column [60..140] x [60..160].
    // Missing top-right notch is [140..260] x [100..160]!
    const lClip: Point2D[] = [
      { x: 60, y: 60 },
      { x: 260, y: 60 },
      { x: 260, y: 100 },
      { x: 140, y: 100 },
      { x: 140, y: 160 },
      { x: 60, y: 160 },
    ];
    // Viewport center is (160, 110). At 90° CCW, model (x, y) -> paper (160 - y, 110 + x).
    // Model (20, -40) -> paper (200, 130) => INSIDE the missing top-right notch [140..260] x [100..160]!
    const docNotch = createBlankDocument('ConcaveNotch', 'mm');
    docNotch.entities = [makeLine(docNotch, 'notch', { x: 20, y: -40 }, { x: 30, y: -40 }, MARK_A)];
    const vpL: PaperViewport = {
      id: 'vp-l-90',
      x: 60,
      y: 60,
      width: 200,
      height: 100,
      camera: { x: 0, y: 0, zoom: 1 },
      scale: 1,
      viewTwistAngle: Math.PI / 2,
      locked: false,
      frozenLayers: [],
      clipPolygon: lClip,
    };
    expect(inspectSingleViewport(docNotch, makeLayout([vpL]), vpL)).toContain('empty');

    // Model (-30, -40) -> paper (200, 80) => INSIDE the bottom bar [60..260] x [60..100]!
    const docInside = createBlankDocument('ConcaveInside', 'mm');
    docInside.entities = [makeLine(docInside, 'in-bar', { x: -30, y: -40 }, { x: -20, y: -40 }, MARK_A)];
    expect(inspectSingleViewport(docInside, makeLayout([vpL]), vpL)).toEqual([]);

    // XREF with its only visible line inside the 90° viewport on layer ONLY_HERE, frozen as Ref|ONLY_HERE in vp:
    const base = createBlankDocument('XrefRotFrozen', 'mm');
    const xref: CadEntity = {
      ...makeBaseProps(base),
      id: 'xr1',
      type: 'xref',
      layer: '0',
      name: 'Ref',
      fileName: 'Ref.dxf',
      position: { x: 0, y: 0 },
      rotation: 0,
      scaleX: 1,
      scaleY: 1,
      opacity: 1,
      loaded: true,
      layers: [
        {
          name: 'ONLY_HERE',
          color: '#ff00ff',
          visible: true,
          frozen: false,
          locked: false,
          printable: true,
          lineweight: 0.25,
          linetype: 'CONTINUOUS',
        },
      ],
      layerOverrides: {},
      entities: [makeLine(base, 'xl1', { x: 0, y: 80 }, { x: 10, y: 80 }, MARK_A, 'ONLY_HERE')],
    } as CadEntity;
    const xrefDoc: CadDocument = { ...base, entities: [xref] };
    const vpXref: PaperViewport = {
      id: 'vp-xref-90',
      x: 60,
      y: 80,
      width: 200,
      height: 80,
      camera: { x: 0, y: 0, zoom: 1 },
      scale: 1,
      viewTwistAngle: Math.PI / 2,
      locked: false,
      frozenLayers: ['Ref|ONLY_HERE'],
    };
    const layXref = makeLayout([vpXref]);
    expect(inspectSingleViewport(xrefDoc, layXref, vpXref)).toContain('empty');
    expect(sheetPrintsNothing(xrefDoc, layXref)).toBe(true);
    expect(inspectSingleViewport(xrefDoc, layXref, { ...vpXref, frozenLayers: [] })).toEqual([]);
    expect(sheetPrintsNothing(xrefDoc, makeLayout([{ ...vpXref, frozenLayers: [] }]))).toBe(false);
  });
});
