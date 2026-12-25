import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  darkenLightPlotColor,
  makeBaseProps,
  type CadDocument,
  type CadEntity,
  type LayoutConfig,
  type PaperViewport,
} from '@core/index';
import {
  computePaperSheetTransform,
  computeViewportModelTransform,
  normalizeViewportTwistRad,
  viewportDcsToWcsCenter,
  viewportFrameCornersInModel,
  viewportModelCullBounds,
  viewportModelToPaperMm,
  viewportPaperMmToModel,
  viewportWcsToDcsCenter,
} from '@core/paperSheet';
import { parseDxf, writeDxf } from '@dxf/index';
import { parseDwg } from '@dwg/reader';
import { writeDwgR2000WithReport } from '@dwg/r2000Writer';
import type { Point2D } from '@geom/index';
import { renderPaperSpaceLayout } from '../renderer/canvasRenderer';
import { exportMultiLayoutPdf } from './multiPagePdf';
import { exportDocumentToPdf } from './pdfExporter';
import { deserializeProject, serializeProject } from './projectIO';

const PT = 72 / 25.4;
const DEG = Math.PI / 180;
const MARK = '#ff00ff';
const MARK_PLOT = darkenLightPlotColor(MARK);
const HATCH_COLOR = '#00aa55';
const HATCH_PLOT = darkenLightPlotColor(HATCH_COLOR);
const TEXT_COLOR = '#0044cc';

const hexOf = (rgb: string) => '#' + rgb.split(',').map((v) => Number(v).toString(16).padStart(2, '0')).join('');

interface RecordedStroke {
  color: string;
  pts: Point2D[];
}

interface RecordedText {
  text: string;
  xMm: number;
  yMm: number;
  /** Direction of the text baseline in sheet mm (unit vector, +Y up). */
  dirX: number;
  dirY: number;
}

/** Extract stroked paths and text matrices from the first PDF page content stream, in sheet mm (+Y up). */
function inspectPdfPage(bytes: Uint8Array, pageIndex = 0): { strokes: RecordedStroke[]; texts: RecordedText[] } {
  const raw = new TextDecoder('latin1').decode(bytes);
  const streams = [...raw.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)].map((s) => s[1]).filter((s) => / [ml]\b|BT\b/.test(s));
  const stream = streams[pageIndex] ?? '';
  const toks = stream.match(/\((?:\\.|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[[^\]]*\]|\/[^\s/[\]()<>]+|[^\s[\]()<>/]+/g) ?? [];
  const strokes: RecordedStroke[] = [];
  const texts: RecordedText[] = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  let tm = [1, 0, 0, 1, 0, 0];
  const st: Array<{ ctm: number[]; s: string }> = [];
  let path: Point2D[][] = [];
  let num: number[] = [];
  let stroke = '0,0,0';
  let lastStr = '';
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
    if (t.startsWith('(') && t.endsWith(')')) {
      lastStr = t.slice(1, -1).replace(/\\([()\\])/g, '$1');
      continue;
    }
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
      case 'BT':
        tm = [1, 0, 0, 1, 0, 0];
        break;
      case 'Tm': {
        const [a, b, c, d, e, f] = num.slice(-6);
        tm = [a, b, c, d, e, f];
        break;
      }
      case 'Tj': {
        const trm = mul(ctm, tm);
        const len = Math.hypot(trm[0], trm[1]) || 1;
        texts.push({
          text: lastStr,
          xMm: trm[4] / PT,
          yMm: trm[5] / PT,
          dirX: trm[0] / len,
          dirY: trm[1] / len,
        });
        break;
      }
      case 'RG':
        stroke = num.slice(-3).map((v) => Math.round(v * 255)).join(',');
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
  return { strokes, texts };
}

/** Recording 2D canvas capturing stroked paths and text positions/orientations in sheet mm (+Y up). */
function recordSheetCanvas(W: number, H: number, layout: LayoutConfig, draw: (ctx: CanvasRenderingContext2D) => void) {
  const { pxPerMm, sx, sy, ph } = computePaperSheetTransform(W, H, layout);
  const toMm = (x: number, y: number): Point2D => ({ x: (x - sx) / pxPerMm, y: ph - (y - sy) / pxPerMm });
  const strokes: RecordedStroke[] = [];
  const texts: RecordedText[] = [];
  let m = [1, 0, 0, 1, 0, 0];
  let state: Record<string, unknown> = { strokeStyle: '#000000', fillStyle: '#000', font: '10px sans-serif', lineWidth: 1, globalAlpha: 1 };
  const stack: Array<{ m: number[]; s: Record<string, unknown> }> = [];
  let path: Point2D[][] = [];
  const apply = (x: number, y: number) => toMm(m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]);
  const mul = (n: number[]) => {
    m = [
      m[0] * n[0] + m[2] * n[1],
      m[1] * n[0] + m[3] * n[1],
      m[0] * n[2] + m[2] * n[3],
      m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4],
      m[1] * n[4] + m[3] * n[5] + m[5],
    ];
  };
  const color = () => String(state.strokeStyle).toLowerCase();
  const ctx: Record<string, unknown> = {
    canvas: { width: W, height: H },
    save: () => stack.push({ m: [...m], s: { ...state } }),
    restore: () => {
      const t = stack.pop();
      if (t) {
        m = t.m;
        state = t.s;
      }
    },
    setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) => {
      m = [a, b, c, d, e, f];
    },
    resetTransform: () => {
      m = [1, 0, 0, 1, 0, 0];
    },
    getTransform: () => ({ a: m[0], b: m[1], c: m[2], d: m[3], e: m[4], f: m[5] }),
    translate: (x: number, y: number) => mul([1, 0, 0, 1, x, y]),
    rotate: (a: number) => mul([Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]),
    scale: (x: number, y: number) => mul([x, 0, 0, y, 0, 0]),
    transform: (a: number, b: number, c: number, d: number, e: number, f: number) => mul([a, b, c, d, e, f]),
    beginPath: () => {
      path = [];
    },
    moveTo: (x: number, y: number) => path.push([apply(x, y)]),
    lineTo: (x: number, y: number) => {
      if (!path.length) path.push([]);
      path[path.length - 1].push(apply(x, y));
    },
    closePath: () => {},
    arc: () => {},
    rect: () => {},
    strokeRect: () => {},
    stroke: () => {
      strokes.push(...path.filter((p) => p.length > 1).map((pts) => ({ color: color(), pts })));
    },
    fillText: (text: string, x = 0, y = 0) => {
      const p0 = apply(x, y);
      const p1 = apply(x + 10, y);
      const dx = p1.x - p0.x;
      const dy = p1.y - p0.y;
      const len = Math.hypot(dx, dy) || 1;
      texts.push({ text, xMm: p0.x, yMm: p0.y, dirX: dx / len, dirY: dy / len });
    },
    measureText: (t: string) => ({
      width: t.length * 6,
      actualBoundingBoxAscent: 7,
      actualBoundingBoxDescent: 2,
      actualBoundingBoxLeft: 0,
      actualBoundingBoxRight: t.length * 6,
    }),
    getLineDash: () => [],
    setLineDash: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    createPattern: () => null,
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  };
  const proxy = new Proxy(ctx, {
    get: (t, k: string) => (k in t ? t[k] : k in state ? state[k] : () => {}),
    set: (t, k: string, v) => {
      if (k in t) t[k] = v;
      else state[k] = v;
      return true;
    },
  });
  draw(proxy as unknown as CanvasRenderingContext2D);
  return { strokes, texts };
}

/** Build a synthetic DXF with 4 Paper Space VIEWPORTs matching AutoCAD LT's exact group 51 & DCS 12/22 conventions. */
function buildSyntheticRotatedViewportDxf(): string {
  const lines: string[] = [
    '0', 'SECTION', '2', 'HEADER',
    '9', '$ACADVER', '1', 'AC1015',
    '9', '$INSUNITS', '70', '4',
    '0', 'ENDSEC',
    '0', 'SECTION', '2', 'ENTITIES',
    // Asymmetric L-shape at (0,0)-(100,0) and (0,0)-(0,40)
    '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '100', '21', '0',
    '0', 'LINE', '8', '0', '10', '0', '20', '0', '11', '0', '21', '40',
    '0', 'TEXT', '8', '0', '10', '10', '20', '12', '40', '10', '50', '0', '1', 'EAST+X',
    // Overall paper viewport (ID=1)
    '0', 'VIEWPORT', '67', '1', '8', '0', '10', '210', '20', '148.5', '40', '420', '41', '297', '68', '1', '69', '1',
    '12', '210', '22', '148.5', '17', '0', '27', '0', '45', '297', '51', '0', '90', '32800',
    // VP 2: 0° centered on WCS (50, 20), 1:1 (viewHeight = 100, vpH = 100)
    '0', 'VIEWPORT', '67', '1', '8', '0', '10', '75', '20', '200', '40', '110', '41', '100', '68', '2', '69', '2',
    '12', '50', '22', '20', '17', '0', '27', '0', '45', '100', '51', '0', '90', '32800',
    // VP 3: +45° centered on WCS (50, 20) -> DCS (21.21320343559641, 49.49747468305833)
    '0', 'VIEWPORT', '67', '1', '8', '0', '10', '205', '20', '200', '40', '110', '41', '100', '68', '3', '69', '3',
    '12', '21.21320343559641', '22', '49.49747468305833', '17', '0', '27', '0', '45', '100', '51', '45', '90', '32800',
    // VP 4: +90° centered on WCS (50, 20) -> DCS (-20, 50)
    '0', 'VIEWPORT', '67', '1', '8', '0', '10', '75', '20', '80', '40', '110', '41', '100', '68', '4', '69', '4',
    '12', '-20', '22', '50', '17', '0', '27', '0', '45', '100', '51', '90', '90', '32800',
    // VP 5: -30° (330°) centered on WCS (180, 95) -> DCS (203.384572681199, -7.727586640478435)
    '0', 'VIEWPORT', '67', '1', '8', '0', '10', '205', '20', '80', '40', '110', '41', '100', '68', '5', '69', '5',
    '12', '203.384572681199', '22', '-7.727586640478435', '17', '0', '27', '0', '45', '100', '51', '330', '90', '32800',
    // VP 6: explicit negative -30° with non-zero WCS targetPoint (100, 50) and DCS offset (80, 45) rotated by -30°
    '0', 'VIEWPORT', '67', '1', '8', '0', '10', '330', '20', '80', '40', '80', '41', '80', '68', '6', '69', '6',
    '12', String(80 * Math.cos(-30 * DEG) - 45 * Math.sin(-30 * DEG)),
    '22', String(80 * Math.sin(-30 * DEG) + 45 * Math.cos(-30 * DEG)),
    '17', '100', '27', '50', '45', '80', '51', '-30', '90', '32800',
    '0', 'ENDSEC',
    '0', 'EOF',
  ];
  return lines.join('\n');
}

function makeAsymmetricDoc(): CadDocument {
  const doc = createBlankDocument('RotTest', 'mm');
  doc.entities = [
    // Primary +X line: (0,0) -> (100,0)
    { ...makeBaseProps(doc), type: 'line', color: MARK, p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as CadEntity,
    // Secondary +Y leg: (0,0) -> (0,40)
    { ...makeBaseProps(doc), type: 'line', color: '#222222', p1: { x: 0, y: 0 }, p2: { x: 0, y: 40 } } as CadEntity,
    // Text aligned along +X
    {
      ...makeBaseProps(doc),
      type: 'text',
      color: TEXT_COLOR,
      position: { x: 10, y: 12 },
      height: 10,
      rotation: 0,
      text: 'EAST+X',
    } as CadEntity,
    // Horizontal line hatch in a 30x20 box (ANSI31 is 45° by default, so angle -45° yields 0° horizontal hatch lines)
    {
      ...makeBaseProps(doc),
      type: 'hatch',
      color: HATCH_COLOR,
      pattern: 'ANSI31',
      angle: -45,
      scale: 5,
      loops: [[
        { x: 20, y: 20 },
        { x: 50, y: 20 },
        { x: 50, y: 40 },
        { x: 20, y: 40 },
      ]],
    } as CadEntity,
  ];
  return doc;
}

function makeSheetWithViewport(vp: PaperViewport): LayoutConfig {
  return {
    id: 'layout-rot',
    name: 'Sheet Rot',
    paperSize: 'A3',
    orientation: 'landscape',
    scale: 0,
    monochrome: false,
    showTitleBlock: false,
    title: 'Sheet Rot',
    author: '',
    drawingNumber: '',
    revision: '',
    viewports: [vp],
  };
}

describe('Rotated Paper Space viewports (visningsfelt-drejet-01)', () => {
  it('unifies forward/inverse paper<->model transforms and DCS<->WCS center across 0°, 45°, 90°, -30°', () => {
    for (const deg of [0, 45, 90, -30]) {
      const twistRad = normalizeViewportTwistRad(deg * DEG);
      const vp: PaperViewport = {
        id: `vp-${deg}`,
        x: 50,
        y: 40,
        width: 120,
        height: 80,
        camera: { x: 50, y: 20, zoom: 1 },
        scale: 1,
        ...(twistRad !== 0 ? { viewTwistAngle: twistRad } : {}),
        locked: false,
        frozenLayers: [],
      };
      const t = computeViewportModelTransform(vp, 'mm');
      expect(t.twistRad).toBeCloseTo(twistRad, 9);

      // Center maps to viewport center
      const cPaper = viewportModelToPaperMm({ x: 50, y: 20 }, t);
      expect(cPaper.x).toBeCloseTo(110, 6);
      expect(cPaper.y).toBeCloseTo(80, 6);

      // (+10, 0) from center rotates CCW by +deg in sheet mm
      const eastPaper = viewportModelToPaperMm({ x: 60, y: 20 }, t);
      expect(eastPaper.x).toBeCloseTo(110 + 10 * Math.cos(twistRad), 6);
      expect(eastPaper.y).toBeCloseTo(80 + 10 * Math.sin(twistRad), 6);

      // Inverse (snap / pick in rotated viewport) recovers exact model point
      for (const pt of [
        { x: 0, y: 0 },
        { x: 100, y: 0 },
        { x: 50, y: 20 },
        { x: 12.34, y: -56.78 },
      ]) {
        const paper = viewportModelToPaperMm(pt, t);
        const back = viewportPaperMmToModel(paper, t);
        expect(back.x).toBeCloseTo(pt.x, 9);
        expect(back.y).toBeCloseTo(pt.y, 9);
      }

      // DCS <-> WCS center round-trip
      const dcs = viewportWcsToDcsCenter({ x: 180, y: 95 }, twistRad);
      const wcs = viewportDcsToWcsCenter({ x: 0, y: 0 }, dcs, twistRad);
      expect(wcs.x).toBeCloseTo(180, 9);
      expect(wcs.y).toBeCloseTo(95, 9);

      // Frame corners in model space map back onto the 4 sheet corners
      const corners = viewportFrameCornersInModel(vp, t);
      const backCorners = corners.map((c) => viewportModelToPaperMm(c, t));
      expect(backCorners[0].x).toBeCloseTo(vp.x, 6);
      expect(backCorners[0].y).toBeCloseTo(vp.y, 6);
      expect(backCorners[2].x).toBeCloseTo(vp.x + vp.width, 6);
      expect(backCorners[2].y).toBeCloseTo(vp.y + vp.height, 6);

      // Cull bounds enclose all 4 model-space viewport corners
      const cull = viewportModelCullBounds(vp, t);
      for (const c of corners) {
        expect(c.x).toBeGreaterThanOrEqual(cull.minX - 1e-6);
        expect(c.x).toBeLessThanOrEqual(cull.maxX + 1e-6);
        expect(c.y).toBeGreaterThanOrEqual(cull.minY - 1e-6);
        expect(c.y).toBeLessThanOrEqual(cull.maxY + 1e-6);
      }
    }
  });

  it('parses DXF VIEWPORT group 51 and recovers WCS camera center from DCS 12/22 + WCS 17/27', () => {
    const doc = parseDxf(buildSyntheticRotatedViewportDxf(), 'rot_vp.dxf');
    const vps = doc.layouts[0]?.viewports ?? [];
    expect(vps).toHaveLength(5);

    // 0°: behaves identically to before (no viewTwistAngle field)
    expect(vps[0].viewTwistAngle).toBeUndefined();
    expect(vps[0].camera.x).toBeCloseTo(50, 4);
    expect(vps[0].camera.y).toBeCloseTo(20, 4);

    // +45°
    expect(vps[1].viewTwistAngle).toBeCloseTo(45 * DEG, 6);
    expect(vps[1].camera.x).toBeCloseTo(50, 4);
    expect(vps[1].camera.y).toBeCloseTo(20, 4);

    // +90°
    expect(vps[2].viewTwistAngle).toBeCloseTo(90 * DEG, 6);
    expect(vps[2].camera.x).toBeCloseTo(50, 4);
    expect(vps[2].camera.y).toBeCloseTo(20, 4);

    // 330° -> -30°
    expect(vps[3].viewTwistAngle).toBeCloseTo(-30 * DEG, 6);
    expect(vps[3].camera.x).toBeCloseTo(180, 4);
    expect(vps[3].camera.y).toBeCloseTo(95, 4);

    // -30° with non-zero targetPoint (100, 50) + DCS offset for (80, 45) -> WCS (180, 95)
    expect(vps[4].viewTwistAngle).toBeCloseTo(-30 * DEG, 6);
    expect(vps[4].camera.x).toBeCloseTo(180, 4);
    expect(vps[4].camera.y).toBeCloseTo(95, 4);
  });

  it('writes DXF VIEWPORT group 51 and DCS 12/22 and round-trips even without Desk2D comment metadata', () => {
    const doc = makeAsymmetricDoc();
    doc.layouts = [
      {
        ...makeSheetWithViewport({
          id: 'vp0',
          x: 20,
          y: 150,
          width: 110,
          height: 100,
          camera: { x: 50, y: 20, zoom: 1 },
          scale: 1,
          locked: false,
          frozenLayers: [],
        }),
        viewports: [
          { id: 'vp0', x: 20, y: 150, width: 110, height: 100, camera: { x: 50, y: 20, zoom: 1 }, scale: 1, locked: false, frozenLayers: [] },
          { id: 'vp45', x: 150, y: 150, width: 110, height: 100, camera: { x: 50, y: 20, zoom: 1 }, scale: 1, viewTwistAngle: 45 * DEG, locked: false, frozenLayers: [] },
          { id: 'vp90', x: 20, y: 30, width: 110, height: 100, camera: { x: 50, y: 20, zoom: 1 }, scale: 1, viewTwistAngle: 90 * DEG, locked: false, frozenLayers: [] },
          { id: 'vp-30', x: 150, y: 30, width: 110, height: 100, camera: { x: 180, y: 95, zoom: 1 }, scale: 1, viewTwistAngle: -30 * DEG, locked: false, frozenLayers: [] },
        ],
      },
    ];

    const dxf = writeDxf(doc);
    // Strip Desk2D 999 metadata comments to prove native DXF VIEWPORT records carry the exact twist + DCS center.
    const rawLines = dxf.split(/\r?\n/);
    const stripped: string[] = [];
    for (let i = 0; i < rawLines.length; i += 2) {
      if (rawLines[i]?.trim() === '999') continue;
      stripped.push(rawLines[i], rawLines[i + 1] ?? '');
    }
    const nativeBack = parseDxf(stripped.join('\n'), 'stripped.dxf');
    const backVps = nativeBack.layouts[0]?.viewports ?? [];
    expect(backVps).toHaveLength(4);
    expect(backVps[0].viewTwistAngle).toBeUndefined();
    expect(backVps[0].camera.x).toBeCloseTo(50, 3);
    expect(backVps[0].camera.y).toBeCloseTo(20, 3);
    expect(backVps[1].viewTwistAngle).toBeCloseTo(45 * DEG, 5);
    expect(backVps[1].camera.x).toBeCloseTo(50, 3);
    expect(backVps[1].camera.y).toBeCloseTo(20, 3);
    expect(backVps[2].viewTwistAngle).toBeCloseTo(90 * DEG, 5);
    expect(backVps[2].camera.x).toBeCloseTo(50, 3);
    expect(backVps[2].camera.y).toBeCloseTo(20, 3);
    expect(backVps[3].viewTwistAngle).toBeCloseTo(-30 * DEG, 5);
    expect(backVps[3].camera.x).toBeCloseTo(180, 3);
    expect(backVps[3].camera.y).toBeCloseTo(95, 3);
  });

  it('round-trips viewTwistAngle in .f2d, opens legacy .f2d unchanged, and preserves twist in DWG R2000 XDATA', async () => {
    const doc = makeAsymmetricDoc();
    doc.layouts = [
      {
        ...makeSheetWithViewport({
          id: 'vp-45',
          x: 20,
          y: 20,
          width: 150,
          height: 120,
          camera: { x: 50, y: 20, zoom: 1 },
          scale: 2,
          viewTwistAngle: 45 * DEG,
          locked: true,
          frozenLayers: [],
        }),
        viewports: [
          { id: 'vp-0', x: 20, y: 150, width: 100, height: 100, camera: { x: 50, y: 20, zoom: 1 }, scale: 1, locked: false, frozenLayers: [] },
          { id: 'vp-45', x: 140, y: 150, width: 100, height: 100, camera: { x: 50, y: 20, zoom: 1 }, scale: 1, viewTwistAngle: 45 * DEG, locked: false, frozenLayers: [] },
          { id: 'vp-m30', x: 260, y: 150, width: 100, height: 100, camera: { x: 180, y: 95, zoom: 1 }, scale: 2, viewTwistAngle: -30 * DEG, locked: true, frozenLayers: [] },
        ],
      },
    ];

    // .f2d round-trip
    const f2d = serializeProject(doc);
    const backF2d = deserializeProject(f2d, 'rot.f2d');
    const vpsF2d = backF2d.layouts[0].viewports!;
    expect(vpsF2d[0].viewTwistAngle).toBeUndefined();
    expect(vpsF2d[1].viewTwistAngle).toBeCloseTo(45 * DEG, 9);
    expect(vpsF2d[2].viewTwistAngle).toBeCloseTo(-30 * DEG, 9);

    // Invalid viewTwistAngle rejected
    const broken = JSON.parse(f2d);
    broken.document.layouts[0].viewports[1].viewTwistAngle = 'not-a-number';
    expect(() => deserializeProject(JSON.stringify(broken), 'bad.f2d')).toThrow();

    // DWG R2000 XDATA round-trip
    const { bytes } = writeDwgR2000WithReport(doc);
    const { doc: backDwg } = await parseDwg(bytes, 'rot.dwg');
    const vpsDwg = backDwg.layouts.find((l) => l.name === 'Sheet Rot')?.viewports ?? [];
    expect(vpsDwg).toHaveLength(3);
    expect(vpsDwg[0].viewTwistAngle).toBeUndefined();
    expect(vpsDwg[1].viewTwistAngle).toBeCloseTo(45 * DEG, 6);
    expect(vpsDwg[2].viewTwistAngle).toBeCloseTo(-30 * DEG, 6);
  });

  it.each([0, 45, 90, -30])('renders identical rotated geometry, text, and hatch on screen and PDF at %d°', (deg) => {
    const twistRad = normalizeViewportTwistRad(deg * DEG);
    const doc = makeAsymmetricDoc();
    const vp: PaperViewport = {
      id: `vp-${deg}`,
      x: 110,
      y: 60,
      width: 200,
      height: 160,
      camera: { x: 50, y: 20, zoom: 1 },
      scale: 1,
      ...(twistRad !== 0 ? { viewTwistAngle: twistRad } : {}),
      locked: false,
      frozenLayers: [],
    };
    const layout = makeSheetWithViewport(vp);
    doc.layouts = [layout];

    const t = computeViewportModelTransform(vp, 'mm');
    const expectedP1 = viewportModelToPaperMm({ x: 0, y: 0 }, t);
    const expectedP2 = viewportModelToPaperMm({ x: 100, y: 0 }, t);

    // Screen canvas
    const screen = recordSheetCanvas(1200, 800, layout, (ctx) => renderPaperSpaceLayout(ctx, 1200, 800, doc, layout));
    const screenMark = screen.strokes.find((s) => s.color === MARK_PLOT);
    expect(screenMark).toBeDefined();
    expect(screenMark!.pts[0].x).toBeCloseTo(expectedP1.x, 1);
    expect(screenMark!.pts[0].y).toBeCloseTo(expectedP1.y, 1);
    expect(screenMark!.pts[1].x).toBeCloseTo(expectedP2.x, 1);
    expect(screenMark!.pts[1].y).toBeCloseTo(expectedP2.y, 1);

    // PDF export (single sheet)
    const pdf = inspectPdfPage(exportDocumentToPdf(doc, layout));
    const pdfMark = pdf.strokes.find((s) => s.color === MARK_PLOT);
    expect(pdfMark).toBeDefined();
    expect(pdfMark!.pts[0].x).toBeCloseTo(expectedP1.x, 1);
    expect(pdfMark!.pts[0].y).toBeCloseTo(expectedP1.y, 1);
    expect(pdfMark!.pts[1].x).toBeCloseTo(expectedP2.x, 1);
    expect(pdfMark!.pts[1].y).toBeCloseTo(expectedP2.y, 1);

    // Screen vs PDF parity within 0.1 mm
    expect(Math.hypot(screenMark!.pts[0].x - pdfMark!.pts[0].x, screenMark!.pts[0].y - pdfMark!.pts[0].y)).toBeLessThan(0.1);
    expect(Math.hypot(screenMark!.pts[1].x - pdfMark!.pts[1].x, screenMark!.pts[1].y - pdfMark!.pts[1].y)).toBeLessThan(0.1);

    // Text rotates with the viewport on both screen and PDF
    const screenText = screen.texts.find((x) => x.text === 'EAST+X');
    const pdfText = pdf.texts.find((x) => x.text === 'EAST+X');
    expect(screenText).toBeDefined();
    expect(pdfText).toBeDefined();
    expect(screenText!.dirX).toBeCloseTo(Math.cos(twistRad), 3);
    expect(screenText!.dirY).toBeCloseTo(Math.sin(twistRad), 3);
    expect(pdfText!.dirX).toBeCloseTo(Math.cos(twistRad), 3);
    expect(pdfText!.dirY).toBeCloseTo(Math.sin(twistRad), 3);

    // Hatch lines rotate with the viewport on both screen and PDF
    const screenHatch = screen.strokes.filter((s) => s.color === HATCH_PLOT && s.pts.length === 2);
    const pdfHatch = pdf.strokes.filter((s) => s.color === HATCH_PLOT && s.pts.length === 2);
    expect(screenHatch.length).toBeGreaterThan(0);
    expect(pdfHatch.length).toBeGreaterThan(0);
    const checkHatchAngle = (seg: RecordedStroke) => {
      const dx = seg.pts[1].x - seg.pts[0].x;
      const dy = seg.pts[1].y - seg.pts[0].y;
      const len = Math.hypot(dx, dy);
      const dot = Math.abs((dx / len) * Math.cos(twistRad) + (dy / len) * Math.sin(twistRad));
      expect(dot).toBeCloseTo(1, 2);
    };
    checkHatchAngle(screenHatch[0]);
    checkHatchAngle(pdfHatch[0]);
  });

  it('does not cull entities sitting in the rotated corners of a rectangular viewport (screen & PDF) and supports multi-sheet PDF', () => {
    // Viewport 200x40 mm rotated 45° centered at (0,0), scale 1:1.
    // Paper point (+90, 0) maps to model (+90*cos45, -90*sin45) = (+63.64, -63.64),
    // which has |y| = 63.64 > unrotated half-height 20! An unrotated cull box would wrongly drop it!
    const doc = createBlankDocument('CornerCull', 'mm');
    doc.entities = [
      { ...makeBaseProps(doc), type: 'line', color: MARK, p1: { x: 60, y: -65 }, p2: { x: 68, y: -62 } } as CadEntity,
    ];
    const vp: PaperViewport = {
      id: 'vp-strip',
      x: 110,
      y: 120,
      width: 200,
      height: 40,
      camera: { x: 0, y: 0, zoom: 1 },
      scale: 1,
      viewTwistAngle: 45 * DEG,
      locked: false,
      frozenLayers: [],
    };
    const lay1 = makeSheetWithViewport(vp);
    const lay2: LayoutConfig = { ...lay1, id: 'layout-rot-2', name: 'Sheet Rot 2', viewports: [{ ...vp, id: 'vp-strip-2', viewTwistAngle: -30 * DEG }] };
    doc.layouts = [lay1, lay2];

    const screen = recordSheetCanvas(1200, 800, lay1, (ctx) => renderPaperSpaceLayout(ctx, 1200, 800, doc, lay1));
    expect(screen.strokes.some((s) => s.color === MARK_PLOT)).toBe(true);

    const multiPdf = exportMultiLayoutPdf(doc, [lay1.id, lay2.id]);
    const page1 = inspectPdfPage(multiPdf, 0);
    expect(page1.strokes.some((s) => s.color === MARK_PLOT)).toBe(true);
  });

  it('keeps screen/PDF parity for FIT scale, polygonal clipPolygon, MTEXT, VPLAYER freeze/overrides, and DWG lean fallback', async () => {
    const doc = makeAsymmetricDoc();
    doc.layers.push({
      name: 'HIDE_ME',
      color: '#ff8800',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    });
    doc.entities.push(
      { ...makeBaseProps(doc), layer: 'HIDE_ME', type: 'line', color: '#ff8800', p1: { x: 0, y: 30 }, p2: { x: 80, y: 30 } } as CadEntity,
      {
        ...makeBaseProps(doc),
        type: 'mtext',
        color: TEXT_COLOR,
        position: { x: 10, y: -15 },
        height: 8,
        width: 80,
        rotation: 0,
        text: 'MTEXT-ROT',
      } as CadEntity,
    );

    const twistRad = 45 * DEG;
    const vpFitClip: PaperViewport = {
      id: 'vp-fit-clip',
      x: 80,
      y: 50,
      width: 240,
      height: 180,
      camera: { x: 50, y: 10, zoom: 1 },
      scale: 0, // FIT
      viewTwistAngle: twistRad,
      locked: false,
      frozenLayers: ['HIDE_ME'],
      clipPolygon: [
        { x: 90, y: 60 },
        { x: 310, y: 60 },
        { x: 260, y: 220 },
        { x: 110, y: 220 },
      ],
    };
    const lay = makeSheetWithViewport(vpFitClip);
    doc.layouts = [lay];

    const screen = recordSheetCanvas(1200, 800, lay, (ctx) => renderPaperSpaceLayout(ctx, 1200, 800, doc, lay));
    const pdf = inspectPdfPage(exportDocumentToPdf(doc, lay));

    // Frozen VPLAYER layer must stay hidden on both screen and PDF
    const hidePlot = darkenLightPlotColor('#ff8800');
    expect(screen.strokes.some((s) => s.color === '#ff8800' || s.color === hidePlot)).toBe(false);
    expect(pdf.strokes.some((s) => s.color === '#ff8800' || s.color === hidePlot)).toBe(false);

    // Primary line matches between screen and PDF at FIT scale + 45° twist
    const sMark = screen.strokes.find((s) => s.color === MARK_PLOT)!;
    const pMark = pdf.strokes.find((s) => s.color === MARK_PLOT)!;
    expect(sMark).toBeDefined();
    expect(pMark).toBeDefined();
    expect(Math.hypot(sMark.pts[0].x - pMark.pts[0].x, sMark.pts[0].y - pMark.pts[0].y)).toBeLessThan(0.15);
    expect(Math.hypot(sMark.pts[1].x - pMark.pts[1].x, sMark.pts[1].y - pMark.pts[1].y)).toBeLessThan(0.15);

    // MTEXT rotates with the viewport on both screen and PDF
    const sMtext = screen.texts.find((t) => t.text.includes('MTEXT-ROT'));
    const pMtext = pdf.texts.find((t) => t.text.includes('MTEXT-ROT'));
    expect(sMtext).toBeDefined();
    expect(pMtext).toBeDefined();
    expect(sMtext!.dirX).toBeCloseTo(Math.cos(twistRad), 3);
    expect(sMtext!.dirY).toBeCloseTo(Math.sin(twistRad), 3);
    expect(pMtext!.dirX).toBeCloseTo(Math.cos(twistRad), 3);
    expect(pMtext!.dirY).toBeCloseTo(Math.sin(twistRad), 3);

    // DWG R2000 lean fallback (long frozen-layer list trimmed) still preserves viewTwistAngle
    const leanDoc: CadDocument = {
      ...doc,
      layouts: [
        {
          ...lay,
          viewports: [
            {
              ...vpFitClip,
              scale: 1,
              clipPolygon: undefined,
              frozenLayers: Array.from({ length: 900 }, (_, k) => `LAYER_LONG_NAME_${k}`),
            },
          ],
        },
      ],
    };
    const res = writeDwgR2000WithReport(leanDoc);
    expect(res.layoutViewports.trimmed).toBe(1);
    const { doc: backLean } = await parseDwg(res.bytes, 'lean.dwg');
    const backVp = backLean.layouts.find((l) => l.name === lay.name)?.viewports?.[0];
    expect(backVp?.viewTwistAngle).toBeCloseTo(twistRad, 6);
  });
});
