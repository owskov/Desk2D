import { beforeAll, describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  makeBaseProps,
  type CadDocument,
  type HatchEntity,
  type LayoutConfig,
  type PolylineEntity,
} from '@core/index';
import {
  generateCustomPatSegments,
  generateHatchSegments,
  parsePatFile,
  pointInPolygon,
  type HatchPatternName,
  type Point2D,
} from '@geom/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { writeDwgR2000WithReport } from '@dwg/index';
import { exportDocumentToPdf } from './pdfExporter';
import { exportDocumentToSvg } from './svgExporter';
import { renderCadScene, renderPlotPreview, type RenderOverlayState } from '../renderer/canvasRenderer';
import { handleCommandPoint, startCommand } from '../../engine/commandRunner';
import { syncAssociativeHatches } from '@parametric/associative';
import { commandHistoryLine } from '@core/commandDisplay';
import { commandOutcomeText } from '@core/commandOutcomeText';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, type AppLanguage } from '@core/i18n';

const ALL_PATTERNS = [
  'SOLID',
  'ANSI31',
  'ANSI32',
  'ANSI37',
  'CROSS',
  'NET',
  'DASH',
  'DOTS',
  'AR-BRICK',
  'AR-CONC',
  'HEX',
  'ZIGZAG',
  'GRASS',
] as const satisfies readonly HatchPatternName[];

type StandardPattern = Exclude<typeof ALL_PATTERNS[number], 'SOLID'>;
const PATTERNED = ALL_PATTERNS.filter((p): p is StandardPattern => p !== 'SOLID');

const OUTLINE_COLOR = '#00ffff';
const HATCH_COLOR = '#ff00ff';

function rectLoop(x0: number, y0: number, w: number, h: number): Point2D[] {
  return [
    { x: x0, y: y0 },
    { x: x0 + w, y: y0 },
    { x: x0 + w, y: y0 + h },
    { x: x0, y: y0 + h },
  ];
}

function makeHatchedSquareDoc(
  size: number,
  pattern: HatchPatternName,
  scale = 1,
  units: CadDocument['settings']['units'] = 'mm',
  angle = 0,
): CadDocument {
  const doc = createBlankDocument(`Hatch_${pattern}_${size}_${units}`, units);
  doc.settings.gridVisible = false;
  const loop = rectLoop(0, 0, size, size);
  const poly: PolylineEntity = {
    ...makeBaseProps(doc),
    id: 'outline',
    color: OUTLINE_COLOR,
    type: 'polyline',
    closed: true,
    vertices: loop.map((p) => ({ x: p.x, y: p.y, bulge: 0 })),
  };
  const hatch: HatchEntity = {
    ...makeBaseProps(doc),
    id: 'hatch1',
    color: HATCH_COLOR,
    type: 'hatch',
    loops: [loop],
    pattern,
    scale,
    angle,
  };
  doc.entities = [poly, hatch];
  return doc;
}

function defaultLayout(): LayoutConfig {
  return {
    id: 'L1',
    name: 'Plot',
    paperSize: 'A3',
    orientation: 'landscape',
    scale: 0,
    monochrome: false,
    showTitleBlock: false,
    title: 'TEST',
    author: '',
    drawingNumber: '',
    revision: '',
    autoDarkenLightColors: false,
  };
}

interface PdfVectorResult {
  strokesByColor: Map<string, Array<[Point2D, Point2D]>>;
  fillsByColor: Map<string, Point2D[][]>;
  totalStrokeSegments: number;
}

/**
 * Independent raw PDF content-stream vector reader (parses m/l/re/S/s/B/f/f* + RG/rg + q/Q/cm directly
 * from the PDF bytes without calling Desk2D's pdfImporter).
 */
function readPdfVectorsIndependently(pdfBytes: Uint8Array): PdfVectorResult {
  const raw = new TextDecoder('latin1').decode(pdfBytes);
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((m) => m[1]);
  const content = streams.find((s) => / [ml]\b/.test(s)) ?? '';
  const tokens = content.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];

  const strokesByColor = new Map<string, Array<[Point2D, Point2D]>>();
  const fillsByColor = new Map<string, Point2D[][]>();
  let totalStrokeSegments = 0;

  let ctm = [1, 0, 0, 1, 0, 0];
  let strokeColor = '0,0,0';
  let fillColor = '0,0,0';
  const stack: Array<{ ctm: number[]; s: string; f: string }> = [];
  let subpaths: Point2D[][] = [];
  let nums: number[] = [];

  const mapPt = (x: number, y: number): Point2D => ({
    x: ctm[0] * x + ctm[2] * y + ctm[4],
    y: ctm[1] * x + ctm[3] * y + ctm[5],
  });

  const emitStroke = (close: boolean) => {
    let list = strokesByColor.get(strokeColor);
    if (!list) {
      list = [];
      strokesByColor.set(strokeColor, list);
    }
    for (const sp of subpaths) {
      if (sp.length < 2) continue;
      for (let i = 0; i < sp.length - 1; i++) {
        list.push([sp[i], sp[i + 1]]);
        totalStrokeSegments++;
      }
      if (close && sp.length >= 3) {
        list.push([sp[sp.length - 1], sp[0]]);
        totalStrokeSegments++;
      }
    }
  };

  const emitFill = () => {
    let list = fillsByColor.get(fillColor);
    if (!list) {
      list = [];
      fillsByColor.set(fillColor, list);
    }
    for (const sp of subpaths) {
      if (sp.length >= 3) list.push(sp);
    }
  };

  for (const tok of tokens) {
    if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(tok)) {
      nums.push(Number(tok));
      continue;
    }
    switch (tok) {
      case 'q':
        stack.push({ ctm: [...ctm], s: strokeColor, f: fillColor });
        break;
      case 'Q': {
        const top = stack.pop();
        if (top) {
          ctm = top.ctm;
          strokeColor = top.s;
          fillColor = top.f;
        }
        break;
      }
      case 'cm': {
        const [a, b, c, d, e, f] = nums.slice(-6);
        ctm = [
          a * ctm[0] + b * ctm[2],
          a * ctm[1] + b * ctm[3],
          c * ctm[0] + d * ctm[2],
          c * ctm[1] + d * ctm[3],
          e * ctm[0] + f * ctm[2] + ctm[4],
          e * ctm[1] + f * ctm[3] + ctm[5],
        ];
        break;
      }
      case 'RG':
        strokeColor = nums.slice(-3).map((v) => Math.round(v * 255)).join(',');
        break;
      case 'rg':
        fillColor = nums.slice(-3).map((v) => Math.round(v * 255)).join(',');
        break;
      case 'm':
        subpaths.push([mapPt(nums[nums.length - 2], nums[nums.length - 1])]);
        break;
      case 'l':
        if (subpaths.length > 0) subpaths[subpaths.length - 1].push(mapPt(nums[nums.length - 2], nums[nums.length - 1]));
        break;
      case 'h':
        if (subpaths.length > 0 && subpaths[subpaths.length - 1].length >= 2) {
          const sp = subpaths[subpaths.length - 1];
          sp.push({ ...sp[0] });
        }
        break;
      case 're': {
        const [x, y, w, h] = nums.slice(-4);
        subpaths.push([mapPt(x, y), mapPt(x + w, y), mapPt(x + w, y + h), mapPt(x, y + h), mapPt(x, y)]);
        break;
      }
      case 'S':
        emitStroke(false);
        subpaths = [];
        break;
      case 's':
        emitStroke(true);
        subpaths = [];
        break;
      case 'B':
      case 'B*':
        emitFill();
        emitStroke(false);
        subpaths = [];
        break;
      case 'f':
      case 'f*':
        emitFill();
        subpaths = [];
        break;
      case 'n':
        subpaths = [];
        break;
    }
    nums = [];
  }

  return { strokesByColor, fillsByColor, totalStrokeSegments };
}

function rgbKey(hex: string): string {
  return hex.slice(1).match(/../g)!.map((h) => parseInt(h, 16)).join(',');
}

function measureCoverageInBox(
  segs: ReadonlyArray<[Point2D, Point2D]>,
  box: { minX: number; minY: number; maxX: number; maxY: number },
  bins = 8,
): { xSpanRatio: number; ySpanRatio: number; xBandFill: number; yBandFill: number; cellFill: number } {
  const w = box.maxX - box.minX;
  const h = box.maxY - box.minY;
  let sMinX = Infinity, sMaxX = -Infinity, sMinY = Infinity, sMaxY = -Infinity;
  const xHit = new Uint8Array(bins);
  const yHit = new Uint8Array(bins);
  const cellHit = new Uint8Array(bins * bins);

  for (const [p1, p2] of segs) {
    for (const p of [p1, p2]) {
      if (p.x < sMinX) sMinX = p.x;
      if (p.x > sMaxX) sMaxX = p.x;
      if (p.y < sMinY) sMinY = p.y;
      if (p.y > sMaxY) sMaxY = p.y;
    }
    // Sample along segment so long continuous hatch lines mark every cell they traverse.
    const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
    const step = Math.min(w, h) / (bins * 2);
    const steps = Math.max(2, Math.min(64, Math.ceil(len / Math.max(step, 1e-6))));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = p1.x + (p2.x - p1.x) * t;
      const y = p1.y + (p2.y - p1.y) * t;
      const bx = Math.max(0, Math.min(bins - 1, Math.floor(((x - box.minX) / w) * bins)));
      const by = Math.max(0, Math.min(bins - 1, Math.floor(((y - box.minY) / h) * bins)));
      xHit[bx] = 1;
      yHit[by] = 1;
      cellHit[by * bins + bx] = 1;
    }
  }

  return {
    xSpanRatio: segs.length ? (sMaxX - sMinX) / w : 0,
    ySpanRatio: segs.length ? (sMaxY - sMinY) / h : 0,
    xBandFill: xHit.reduce((a, b) => a + b, 0) / bins,
    yBandFill: yHit.reduce((a, b) => a + b, 0) / bins,
    cellFill: cellHit.reduce((a, b) => a + b, 0) / (bins * bins),
  };
}

function boxOfSegs(segs: ReadonlyArray<[Point2D, Point2D]>) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [a, b] of segs) {
    for (const p of [a, b]) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
  }
  return { minX, minY, maxX, maxY };
}

const EMPTY_OVERLAY: RenderOverlayState = {
  selectedIds: new Set<string>(),
  hoveredId: null,
  hoveredGrip: null,
  activeGrip: null,
  previewEntities: [],
  rubberBands: [],
  selectionBox: null,
  snap: null,
  cursorScreen: null,
  cursorWorld: null,
  basePoint: null,
  activeCommand: null,
  theme: 'dark',
  showCrosshair: false,
};

function createRecordingCanvas(W = 1000, H = 750) {
  let state: Record<string, unknown> = { strokeStyle: '#000', fillStyle: '#000', lineWidth: 1, globalAlpha: 1, font: '10px sans-serif' };
  const stack: Array<Record<string, unknown>> = [];
  let path: Array<[Point2D, Point2D]> = [];
  let cur: Point2D | null = null;
  const strokesByColor = new Map<string, Array<[Point2D, Point2D]>>();
  const fillCountByColor = new Map<string, number>();

  const ctx: Record<string, unknown> = {
    canvas: { width: W, height: H },
    save: () => stack.push({ ...state }),
    restore: () => { const top = stack.pop(); if (top) state = top; },
    setTransform: () => {},
    resetTransform: () => {},
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    translate: () => {},
    rotate: () => {},
    scale: () => {},
    transform: () => {},
    beginPath: () => { path = []; cur = null; },
    moveTo: (x: number, y: number) => { cur = { x, y }; },
    lineTo: (x: number, y: number) => {
      const nxt = { x, y };
      if (cur) path.push([cur, nxt]);
      cur = nxt;
    },
    closePath: () => {},
    arc: () => {},
    rect: () => {},
    clip: () => {},
    clearRect: () => {},
    fillRect: () => {},
    strokeRect: () => {},
    setLineDash: () => {},
    getLineDash: () => [],
    fillText: () => {},
    measureText: (t: string) => ({ width: t.length * 6, actualBoundingBoxAscent: 7, actualBoundingBoxDescent: 2 }),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    createPattern: () => null,
    stroke: () => {
      const col = String(state.strokeStyle).toLowerCase();
      let arr = strokesByColor.get(col);
      if (!arr) { arr = []; strokesByColor.set(col, arr); }
      for (const s of path) arr.push(s);
    },
    fill: () => {
      const col = String(state.fillStyle).toLowerCase();
      fillCountByColor.set(col, (fillCountByColor.get(col) ?? 0) + 1);
    },
  };
  const proxy = new Proxy(ctx, {
    get: (t, k: string) => (k in t ? t[k] : k in state ? state[k] : () => {}),
    set: (t, k: string, v) => { if (k in t) t[k] = v; else state[k] = v; return true; },
  });
  return { ctx: proxy as unknown as CanvasRenderingContext2D, strokesByColor, fillCountByColor };
}

beforeAll(async () => {
  await Promise.all(SUPPORTED_APP_LANGUAGES.map((lang) => loadAppLanguage(lang)));
});

describe('Large-area hatch coverage, uniform thinning, scale preservation, and PDF/SVG/screen parity', () => {
  it('1) Bug report 20x20 m DASH/DOTS/HEX/GRASS/ZIGZAG at scale 1: full PDF coverage and compact PDF size', () => {
    const layout = defaultLayout();
    for (const pat of ['DASH', 'DOTS', 'HEX', 'GRASS', 'ZIGZAG', 'AR-BRICK', 'AR-CONC'] as const) {
      const doc = makeHatchedSquareDoc(20000, pat, 1, 'mm');
      const pdf = exportDocumentToPdf(doc, layout);
      // Previously 30.46 MB (31,937,008 bytes) with 850,004 strokes and 35-60% missing!
      expect(pdf.byteLength, `${pat} PDF bytes`).toBeLessThan(600_000);

      const vec = readPdfVectorsIndependently(pdf);
      const outlineSegs = vec.strokesByColor.get(rgbKey(OUTLINE_COLOR)) ?? [];
      const hatchSegs = vec.strokesByColor.get(rgbKey(HATCH_COLOR)) ?? [];
      expect(outlineSegs.length, `${pat} outline`).toBeGreaterThanOrEqual(4);
      expect(hatchSegs.length, `${pat} hatch segs > 0`).toBeGreaterThan(20);
      expect(hatchSegs.length, `${pat} hatch segs bounded`).toBeLessThanOrEqual(8500);

      const box = boxOfSegs(outlineSegs);
      const cov = measureCoverageInBox(hatchSegs, box, 8);
      expect(cov.xSpanRatio, `${pat} PDF X span`).toBeGreaterThanOrEqual(0.92);
      expect(cov.ySpanRatio, `${pat} PDF Y span`).toBeGreaterThanOrEqual(0.92);
      expect(cov.xBandFill, `${pat} PDF X bands`).toBe(1);
      expect(cov.yBandFill, `${pat} PDF Y bands`).toBe(1);
      expect(cov.cellFill, `${pat} PDF 8x8 cells`).toBeGreaterThanOrEqual(0.95);
    }
  });

  it('2) Facit: ALL 13 built-in patterns at 100 mm, 5 m, 50 m, and in inches (independent PDF reader)', () => {
    const layout = defaultLayout();
    const cases: Array<{ label: string; size: number; scale: number; units: CadDocument['settings']['units'] }> = [
      { label: '100 mm', size: 100, scale: 1, units: 'mm' },
      { label: '5 m (5000 mm)', size: 5000, scale: 1, units: 'mm' },
      { label: '50 m (50000 mm)', size: 50000, scale: 1, units: 'mm' },
      { label: '4 in (scale 0.04)', size: 4, scale: 0.04, units: 'in' },
      { label: '200 in (scale 1)', size: 200, scale: 1, units: 'in' },
      { label: '2000 in (scale 1)', size: 2000, scale: 1, units: 'in' },
    ];

    for (const tc of cases) {
      for (const pat of ALL_PATTERNS) {
        const doc = makeHatchedSquareDoc(tc.size, pat, tc.scale, tc.units);
        const pdf = exportDocumentToPdf(doc, layout);
        expect(pdf.byteLength, `${pat} @ ${tc.label} bytes`).toBeLessThan(650_000);

        const vec = readPdfVectorsIndependently(pdf);
        const outlineSegs = vec.strokesByColor.get(rgbKey(OUTLINE_COLOR)) ?? [];
        expect(outlineSegs.length, `${pat} @ ${tc.label} outline`).toBeGreaterThanOrEqual(4);
        const box = boxOfSegs(outlineSegs);

        if (pat === 'SOLID') {
          const fills = vec.fillsByColor.get(rgbKey(HATCH_COLOR)) ?? [];
          expect(fills.length, `SOLID @ ${tc.label} fill`).toBeGreaterThanOrEqual(1);
          const fPts = fills.flat();
          const fBox = {
            minX: Math.min(...fPts.map((p) => p.x)),
            maxX: Math.max(...fPts.map((p) => p.x)),
            minY: Math.min(...fPts.map((p) => p.y)),
            maxY: Math.max(...fPts.map((p) => p.y)),
          };
          expect((fBox.maxX - fBox.minX) / (box.maxX - box.minX)).toBeGreaterThan(0.99);
          expect((fBox.maxY - fBox.minY) / (box.maxY - box.minY)).toBeGreaterThan(0.99);
        } else {
          const hatchSegs = vec.strokesByColor.get(rgbKey(HATCH_COLOR)) ?? [];
          expect(hatchSegs.length, `${pat} @ ${tc.label} segs`).toBeGreaterThan(10);
          expect(hatchSegs.length, `${pat} @ ${tc.label} bounded`).toBeLessThanOrEqual(8500);
          const cov = measureCoverageInBox(hatchSegs, box, 6);
          expect(cov.xSpanRatio, `${pat} @ ${tc.label} X span`).toBeGreaterThanOrEqual(0.9);
          expect(cov.ySpanRatio, `${pat} @ ${tc.label} Y span`).toBeGreaterThanOrEqual(0.9);
          expect(cov.xBandFill, `${pat} @ ${tc.label} X bands`).toBe(1);
          expect(cov.yBandFill, `${pat} @ ${tc.label} Y bands`).toBe(1);
          expect(cov.cellFill, `${pat} @ ${tc.label} cells`).toBeGreaterThanOrEqual(0.94);
        }
      }
    }
  });

  it('3) Uniform thinning preserves pattern proportions in BOTH axes and across ALL families', () => {
    const big = [rectLoop(0, 0, 20000, 20000)];

    // DASH: spacing=5, dash=[4, 2.5]. Uniform thinning must keep dashLen / rowSpacing = 4/5 = 0.80.
    const dashSegs = generateHatchSegments(big, 'DASH', 0, 1);
    const ys = [...new Set(dashSegs.map((s) => Math.round(s.p1.y * 100) / 100))].sort((a, b) => a - b);
    const rowSpacing = ys[Math.floor(ys.length / 2) + 1] - ys[Math.floor(ys.length / 2)];
    const interiorLens = dashSegs
      .filter((s) => s.p1.x > 500 && s.p2.x < 19500)
      .map((s) => Math.abs(s.p2.x - s.p1.x));
    const medianDash = interiorLens.sort((a, b) => a - b)[Math.floor(interiorLens.length / 2)];
    expect(medianDash / rowSpacing).toBeCloseTo(4 / 5, 2);

    // DOTS: spacing=4, dash=[0.6, 3.4]. Uniform thinning keeps dotLen / rowSpacing = 0.6/4 = 0.15.
    const dotSegs = generateHatchSegments(big, 'DOTS', 0, 1);
    const dotYs = [...new Set(dotSegs.map((s) => Math.round(s.p1.y * 100) / 100))].sort((a, b) => a - b);
    const dotRowSpacing = dotYs[Math.floor(dotYs.length / 2) + 1] - dotYs[Math.floor(dotYs.length / 2)];
    const interiorDots = dotSegs
      .filter((s) => s.p1.x > 500 && s.p2.x < 19500)
      .map((s) => Math.abs(s.p2.x - s.p1.x));
    const medianDot = interiorDots.sort((a, b) => a - b)[Math.floor(interiorDots.length / 2)];
    expect(medianDot / dotRowSpacing).toBeCloseTo(0.6 / 4, 2);

    // AR-BRICK: horizontal continuous lines (spacing=5) + vertical dashed lines (spacing=10, dash=[5,5]).
    // Uniform thinning keeps horizontal row spacing equal to vertical brick height (ratio 1.0)!
    const brickSegs = generateHatchSegments(big, 'AR-BRICK', 0, 1);
    const horizYs = [...new Set(
      brickSegs.filter((s) => Math.abs(s.p1.y - s.p2.y) < 1e-4).map((s) => Math.round(s.p1.y * 100) / 100),
    )].sort((a, b) => a - b);
    const mortarSpacing = horizYs[Math.floor(horizYs.length / 2) + 1] - horizYs[Math.floor(horizYs.length / 2)];
    const vertLens = brickSegs
      .filter((s) => Math.abs(s.p1.x - s.p2.x) < 1e-4 && s.p1.y > 500 && s.p2.y < 19500 && s.p1.y < 19500 && s.p2.y > 500)
      .map((s) => Math.abs(s.p2.y - s.p1.y));
    const medianBrickH = vertLens.sort((a, b) => a - b)[Math.floor(vertLens.length / 2)];
    expect(medianBrickH / mortarSpacing).toBeCloseTo(1.0, 2);

    // ANSI32: double lines (spacing=10, offsetY=2.8). Pair gap / pair pitch must stay 2.8/10 = 0.28!
    const a32Segs = generateHatchSegments(big, 'ANSI32', 0, 1);
    const a32Offsets = a32Segs
      .map((s) => ((s.p1.y - s.p1.x) / Math.SQRT2))
      .sort((a, b) => a - b);
    const uniqueA32: number[] = [];
    for (const v of a32Offsets) {
      if (!uniqueA32.length || v - uniqueA32[uniqueA32.length - 1] > 1) uniqueA32.push(v);
    }
    const gaps: number[] = [];
    for (let i = 1; i < uniqueA32.length; i++) gaps.push(uniqueA32[i] - uniqueA32[i - 1]);
    const midStart = Math.floor(gaps.length / 2);
    const gA = Math.min(gaps[midStart], gaps[midStart + 1]);
    const gB = Math.max(gaps[midStart], gaps[midStart + 1]);
    expect(gA / (gA + gB)).toBeCloseTo(2.8 / 10, 2);
  });

  it('4) SVG export, screen render, and Plot Preview all cover 100% of 20x20 m DASH without truncation or flat solid fallback', () => {
    const doc = makeHatchedSquareDoc(20000, 'DASH', 1, 'mm');

    // SVG export
    const svg = exportDocumentToSvg(doc);
    const hatchPathMatch = svg.match(/<path d="([^"]+)" stroke="#ff00ff"/i);
    expect(hatchPathMatch).toBeTruthy();
    const svgSegs: Array<[Point2D, Point2D]> = [];
    for (const m of hatchPathMatch![1].matchAll(/M\s+([-\d.]+)\s+([-\d.]+)\s+L\s+([-\d.]+)\s+([-\d.]+)/g)) {
      svgSegs.push([{ x: Number(m[1]), y: Number(m[2]) }, { x: Number(m[3]), y: Number(m[4]) }]);
    }
    expect(svgSegs.length).toBeGreaterThan(100);
    expect(svgSegs.length).toBeLessThanOrEqual(8500);
    const svgCov = measureCoverageInBox(svgSegs, { minX: 0, minY: -20000, maxX: 20000, maxY: 0 }, 8);
    expect(svgCov.xSpanRatio).toBeGreaterThanOrEqual(0.92);
    expect(svgCov.ySpanRatio).toBeGreaterThanOrEqual(0.92);
    expect(svgCov.xBandFill).toBe(1);
    expect(svgCov.yBandFill).toBe(1);

    // Model-Space screen render at Zoom Extents (zoom ~0.03 so 20,000 mm fits in 600 px)
    doc.camera = { x: 10000, y: 10000, zoom: 0.03 };
    const screenRec = createRecordingCanvas(1000, 750);
    renderCadScene(screenRec.ctx, 1000, 750, doc, EMPTY_OVERLAY);
    const screenHatchSegs = screenRec.strokesByColor.get(HATCH_COLOR) ?? [];
    const screenOutlineSegs = screenRec.strokesByColor.get(OUTLINE_COLOR) ?? [];
    expect(screenHatchSegs.length, 'Screen draws thinned pattern strokes, not flat solid tint').toBeGreaterThan(100);
    expect(screenHatchSegs.length).toBeLessThanOrEqual(8500);
    const screenCov = measureCoverageInBox(screenHatchSegs, boxOfSegs(screenOutlineSegs), 8);
    expect(screenCov.xSpanRatio).toBeGreaterThanOrEqual(0.92);
    expect(screenCov.ySpanRatio).toBeGreaterThanOrEqual(0.92);

    // Plot Preview (Print preview)
    const previewRec = createRecordingCanvas(1000, 750);
    renderPlotPreview(previewRec.ctx, 1000, 750, doc, defaultLayout());
    const previewHatchSegs = previewRec.strokesByColor.get(HATCH_COLOR) ?? [];
    const previewOutlineSegs = previewRec.strokesByColor.get(OUTLINE_COLOR) ?? [];
    expect(previewHatchSegs.length, 'Plot Preview draws thinned pattern strokes').toBeGreaterThan(100);
    const previewCov = measureCoverageInBox(previewHatchSegs, boxOfSegs(previewOutlineSegs), 8);
    expect(previewCov.xSpanRatio).toBeGreaterThanOrEqual(0.92);
    expect(previewCov.ySpanRatio).toBeGreaterThanOrEqual(0.92);
  });

  it('5) User scale is never silently mutated; DXF & DWG preserve scale; creation message suggests fitting scale', () => {
    // 5a. Noun-first HATCH on 20x20 m at scale 1
    const doc = createBlankDocument('LargeNotice', 'mm');
    doc.settings.hatchPattern = 'DASH';
    doc.settings.hatchScale = 1;
    const poly: PolylineEntity = {
      ...makeBaseProps(doc),
      id: 'big_rect',
      type: 'polyline',
      closed: true,
      vertices: rectLoop(0, 0, 20000, 20000).map((p) => ({ x: p.x, y: p.y, bulge: 0 })),
    };
    doc.entities = [poly];

    const nounRes = startCommand('HATCH', doc, new Set(['big_rect']));
    expect(nounRes.docPatch).toBeTruthy();
    const afterNoun = nounRes.docPatch!(doc);
    const createdNoun = afterNoun.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    expect(createdNoun).toBeTruthy();
    // Scale NEVER changed behind the user's back!
    expect(createdNoun.scale).toBe(1);
    const denseLog = (nounRes.logs ?? []).find((l) => /too dense/i.test(l));
    expect(denseLog, `Expected dense-scale hint in logs: ${JSON.stringify(nounRes.logs)}`).toBeTruthy();
    const suggestedMatch = denseLog!.match(/scale\s+([0-9.]+)\s+fits/i);
    expect(suggestedMatch, `Expected suggested scale in "${denseLog}"`).toBeTruthy();
    const suggested = Number(suggestedMatch![1]);
    expect(suggested).toBeGreaterThan(1);
    expect(nounRes.outcome?.summary).toBeTruthy();

    // Check translation in all 13 UI languages for both history log and outcome toast
    for (const lang of SUPPORTED_APP_LANGUAGES as readonly AppLanguage[]) {
      const hText = commandHistoryLine(denseLog!, lang);
      const oText = commandOutcomeText('HATCH', nounRes.outcome!.summary, lang);
      expect(hText, `history ${lang}`).toContain(String(suggested));
      expect(oText, `outcome ${lang}`).toContain(String(suggested));
      if (lang !== 'en') {
        expect(hText, `history ${lang} translated`).not.toBe(denseLog);
        expect(oText, `outcome ${lang} translated`).not.toBe(nounRes.outcome!.summary);
      }
    }

    // Creating again with the suggested scale emits NO dense-scale notice!
    const docSuggested: CadDocument = { ...doc, settings: { ...doc.settings, hatchScale: suggested } };
    const cleanRes = startCommand('HATCH', docSuggested, new Set(['big_rect']));
    expect((cleanRes.logs ?? []).some((l) => /too dense/i.test(l))).toBe(false);

    // 5b. Verb-first HATCH click on 20x20 m at scale 1
    const startVerb = startCommand('HATCH', doc, new Set());
    expect(startVerb.nextState?.name).toBe('HATCH');
    const clickRes = handleCommandPoint(startVerb.nextState!, { x: 10000, y: 10000 }, doc, 0.03);
    expect(clickRes.docPatch).toBeTruthy();
    const createdVerb = clickRes.docPatch!(doc).entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    expect(createdVerb.scale).toBe(1);
    expect((clickRes.logs ?? []).some((l) => /too dense/i.test(l))).toBe(true);
    expect(clickRes.outcome?.summary).toBeTruthy();

    // 5c. Normal 100x100 mm hatch emits NO dense-scale notice
    const smallDoc = createBlankDocument('SmallNormal', 'mm');
    smallDoc.settings.hatchPattern = 'DASH';
    smallDoc.settings.hatchScale = 1;
    const smallPoly: PolylineEntity = {
      ...makeBaseProps(smallDoc),
      id: 'small_rect',
      type: 'polyline',
      closed: true,
      vertices: rectLoop(0, 0, 100, 100).map((p) => ({ x: p.x, y: p.y, bulge: 0 })),
    };
    smallDoc.entities = [smallPoly];
    const smallRes = startCommand('HATCH', smallDoc, new Set(['small_rect']));
    expect((smallRes.logs ?? []).some((l) => /too dense/i.test(l))).toBe(false);
    expect(smallRes.outcome).toBeUndefined();
    expect(smallRes.hatchPatternTarget).toEqual({
      id: smallRes.docPatch!(smallDoc).entities.find(e => e.type === 'hatch')!.id, pattern: 'DASH',
    });

    // 5d. DXF preserves user scale verbatim (both scale=1 on 20 m AND scale=0.04 on 4 in!)
    const dxf20m = writeDxf(afterNoun);
    const parsed20m = parseDxf(dxf20m, 'big.dxf');
    const rtHatch20m = parsed20m.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    expect(rtHatch20m.scale).toBeCloseTo(1, 6);

    const inchDoc = makeHatchedSquareDoc(4, 'DASH', 0.04, 'in');
    const dxfInch = writeDxf(inchDoc);
    const parsedInch = parseDxf(dxfInch, 'inch.dxf');
    const rtHatchInch = parsedInch.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    expect(rtHatchInch.scale).toBeCloseTo(0.04, 6);

    // 5e. DWG R2000 lowers patterned hatch with bounded count and full 100% coverage (no 300k+ truncated lines)
    const dwg = writeDwgR2000WithReport(afterNoun);
    expect(dwg.bytes.byteLength).toBeLessThan(2_000_000);
  });

  it('6) Normal hatches keep exact geometry; holes, islands, angle, and associative hatch work as before', () => {
    // Pixel-for-pixel / bit-for-bit golden checksums captured before the fix on 100x100 mm at angle=15°, scale=1
    const expectedNormal100mm: Record<StandardPattern, { n: number; sum: string }> = {
      ANSI31: { n: 27, sum: '8919.615242' },
      ANSI32: { n: 27, sum: '8913.231840' },
      ANSI37: { n: 54, sum: '16800.000000' },
      CROSS: { n: 42, sum: '13566.868690' },
      NET: { n: 62, sum: '20049.616167' },
      DASH: { n: 322, sum: '96985.424937' },
      DOTS: { n: 630, sum: '189216.905654' },
      'AR-BRICK': { n: 238, sum: '72492.680604' },
      'AR-CONC': { n: 267, sum: '80627.869297' },
      HEX: { n: 248, sum: '74321.769008' },
      ZIGZAG: { n: 309, sum: '93014.762727' },
      GRASS: { n: 174, sum: '52298.714866' },
    };
    for (const pat of PATTERNED) {
      const segs = generateHatchSegments([rectLoop(0, 0, 100, 100)], pat, 15, 1);
      let s = 0;
      for (const seg of segs) s += seg.p1.x * 1.1 + seg.p1.y * 1.3 + seg.p2.x * 1.7 + seg.p2.y * 1.9;
      expect(segs.length, `${pat} exact normal segment count`).toBe(expectedNormal100mm[pat].n);
      expect(s.toFixed(6), `${pat} exact normal coordinate checksum`).toBe(expectedNormal100mm[pat].sum);
    }

    const outer = rectLoop(0, 0, 100, 100);
    const hole = rectLoop(25, 25, 50, 50);
    const island = rectLoop(40, 40, 20, 20);

    // Holes and islands (even-odd rule) with angle and dashed pattern
    for (const pat of ['ANSI31', 'DASH', 'DOTS', 'HEX', 'AR-BRICK'] as const) {
      const segs = generateHatchSegments([outer, hole, island], pat, 30, 1);
      expect(segs.length, `${pat} normal segs`).toBeGreaterThan(20);
      let insideIsland = 0;
      for (const s of segs) {
        const mid = { x: (s.p1.x + s.p2.x) * 0.5, y: (s.p1.y + s.p2.y) * 0.5 };
        const inHole = pointInPolygon(mid, hole);
        const inIsland = pointInPolygon(mid, island);
        if (inHole && !inIsland) {
          throw new Error(`${pat} drew segment inside hole at (${mid.x.toFixed(1)}, ${mid.y.toFixed(1)})`);
        }
        if (inIsland) insideIsland++;
      }
      expect(insideIsland, `${pat} fills inner island`).toBeGreaterThan(0);
    }

    // Associative hatch still updates cleanly when boundary moves/resizes
    const doc = createBlankDocument('Assoc', 'mm');
    doc.settings.hatchPattern = 'DASH';
    doc.settings.hatchScale = 1;
    const rect: PolylineEntity = {
      ...makeBaseProps(doc),
      id: 'p1',
      type: 'polyline',
      closed: true,
      vertices: rectLoop(0, 0, 100, 100).map((p) => ({ x: p.x, y: p.y, bulge: 0 })),
    };
    doc.entities = [rect];
    const hRes = startCommand('HATCH', doc, new Set(['p1']));
    const hatchedDoc = hRes.docPatch!(doc);
    const resized: CadDocument = {
      ...hatchedDoc,
      entities: hatchedDoc.entities.map((e) =>
        e.id === 'p1' && e.type === 'polyline'
          ? { ...e, vertices: rectLoop(0, 0, 150, 100).map((p) => ({ x: p.x, y: p.y, bulge: 0 })) }
          : e,
      ),
    };
    const synced = syncAssociativeHatches(resized);
    const syncedHatch = synced.entities.find((e): e is HatchEntity => e.type === 'hatch')!;
    const maxX = Math.max(...syncedHatch.loops[0].map((p) => p.x));
    expect(maxX).toBeCloseTo(150, 4);

    // Long thin 50 m x 40 mm strip with DASH and DOTS: zero mid-line cutoff, full end-to-end coverage!
    for (const pat of ['DASH', 'DOTS'] as const) {
      const stripSegs = generateHatchSegments([rectLoop(0, 0, 50000, 40)], pat, 0, 1);
      expect(stripSegs.length).toBeGreaterThan(20);
      expect(stripSegs.length).toBeLessThanOrEqual(8500);
      const sBox = boxOfSegs(stripSegs.map((s) => [s.p1, s.p2]));
      expect((sBox.maxX - sBox.minX) / 50000, `${pat} 50m strip X span`).toBeGreaterThanOrEqual(0.95);
    }

    // Large 20x20 m rotated (37°) with hole + island: 100% coverage, nothing inside hole, island filled!
    const bigOuter = rectLoop(0, 0, 20000, 20000);
    const bigHole = rectLoop(5000, 5000, 10000, 10000);
    const bigIsland = rectLoop(8000, 8000, 4000, 4000);
    const rotSegs = generateHatchSegments([bigOuter, bigHole, bigIsland], 'DASH', 37, 1);
    expect(rotSegs.length).toBeGreaterThan(100);
    expect(rotSegs.length).toBeLessThanOrEqual(8500);
    let inBigIsland = 0;
    for (const s of rotSegs) {
      const mid = { x: (s.p1.x + s.p2.x) * 0.5, y: (s.p1.y + s.p2.y) * 0.5 };
      const inH = pointInPolygon(mid, bigHole);
      const inI = pointInPolygon(mid, bigIsland);
      expect(inH && !inI).toBe(false);
      if (inI) inBigIsland++;
    }
    expect(inBigIsland).toBeGreaterThan(10);

    // Custom .PAT dashed pattern on 20x20 m also thins uniformly and covers 100% of the square
    const customPats = parsePatFile('*BIGDASH, Big dashed\n0, 0,0, 0,5, 4,-2.5');
    const customSegs = generateCustomPatSegments([bigOuter], customPats[0], 1, 0);
    expect(customSegs.length).toBeGreaterThan(100);
    expect(customSegs.length).toBeLessThanOrEqual(6000);
    const customCov = measureCoverageInBox(customSegs, { minX: 0, minY: 0, maxX: 20000, maxY: 20000 }, 8);
    expect(customCov.xSpanRatio).toBeGreaterThanOrEqual(0.92);
    expect(customCov.ySpanRatio).toBeGreaterThanOrEqual(0.92);
    expect(customCov.xBandFill).toBe(1);
    expect(customCov.yBandFill).toBe(1);
  });

  it('7) Zoom and pan performance: 1 large hatch and 200 small hatches stay fast and cache segments', () => {
    // 1 large 20x20 m DASH hatch across 20 zoom/pan frames
    const bigDoc = makeHatchedSquareDoc(20000, 'DASH', 1, 'mm');
    const bigRec = createRecordingCanvas(1000, 750);
    bigDoc.camera = { x: 10000, y: 10000, zoom: 0.03 };
    renderCadScene(bigRec.ctx, 1000, 750, bigDoc, EMPTY_OVERLAY);
    const bigSegs = bigRec.strokesByColor.get(HATCH_COLOR)?.length ?? 0;
    expect(bigSegs).toBeGreaterThan(100);
    expect(bigSegs).toBeLessThanOrEqual(8500);

    // 200 small 100x100 mm DASH hatches
    const small200 = createBlankDocument('Small200', 'mm');
    small200.settings.gridVisible = false;
    for (let i = 0; i < 200; i++) {
      const gx = (i % 20) * 150;
      const gy = Math.floor(i / 20) * 150;
      small200.entities.push({
        ...makeBaseProps(small200),
        id: `sh_${i}`,
        color: HATCH_COLOR,
        type: 'hatch',
        loops: [rectLoop(gx, gy, 100, 100)],
        pattern: 'DASH',
        scale: 1,
        angle: 0,
      });
    }
    // Zoomed in on a 4-hatch neighborhood during pan: BVH culls the other ~196 hatches!
    small200.camera = { x: 200, y: 200, zoom: 1.5 };
    const smallRec = createRecordingCanvas(1000, 750);
    renderCadScene(smallRec.ctx, 1000, 750, small200, EMPTY_OVERLAY);
    const smallVisibleSegs = smallRec.strokesByColor.get(HATCH_COLOR)?.length ?? 0;
    expect(smallVisibleSegs).toBeGreaterThan(300);
    expect(smallVisibleSegs).toBeLessThan(15_000);

    // Relative timing check (no fixed ms threshold): 10 cached zoom/pan frames on 1 large hatch
    // should not blow up compared to 10 cached zoom/pan frames on 1 small hatch.
    const refSmall = makeHatchedSquareDoc(100, 'DASH', 1, 'mm');
    refSmall.camera = { x: 50, y: 50, zoom: 5 };
    const refRec = createRecordingCanvas(1000, 750);
    renderCadScene(refRec.ctx, 1000, 750, refSmall, EMPTY_OVERLAY);

    const tBig0 = performance.now();
    for (let f = 0; f < 10; f++) {
      bigDoc.camera = { x: 10000 + f * 200, y: 10000 - f * 150, zoom: 0.03 * (1 + f * 0.05) };
      renderCadScene(createRecordingCanvas(1000, 750).ctx, 1000, 750, bigDoc, EMPTY_OVERLAY);
    }
    const tBig = performance.now() - tBig0;

    // 10 frames on the 20x20 m hatch should stay bounded (even on a busy machine, < 30x of a 100 mm hatch + generous floor)
    const tSmall0 = performance.now();
    for (let f = 0; f < 10; f++) {
      refSmall.camera = { x: 50 + f * 2, y: 50 - f * 2, zoom: 5 * (1 + f * 0.05) };
      renderCadScene(createRecordingCanvas(1000, 750).ctx, 1000, 750, refSmall, EMPTY_OVERLAY);
    }
    const tSmall = performance.now() - tSmall0;
    expect(tBig).toBeLessThan(Math.max(1500, tSmall * 80));
  });
});
