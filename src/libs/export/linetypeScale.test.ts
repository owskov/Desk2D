import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  type CadDocument,
  type CadEntity,
  type CadUnit,
  type LayoutConfig,
  type PaperViewport,
} from '@core/index';
import { parseDxf } from '../dxf/parser';
import { writeDxf } from '../dxf/writer';
import { renderCadScene } from '../renderer/canvasRenderer';
import { exportDocumentToPdf } from './pdfExporter';
import { deserializeProject, serializeProject } from './projectIO';
import { exportDocumentToSvg } from './svgExporter';

// linjetype-skala-02 (facit in the task report). DASHED is [12, 6]. A DXF/DWG drawing measures its pattern in drawing
// units (× LTSCALE × the object's scale, not the block's), so the paper length follows the print scale. A Desk2D
// drawing keeps the length it has always printed on paper: 0.45 pt per pattern unit (1.905 / 0.953 mm) at any scale.

const PT_PER_MM = 72 / 25.4;
const BLUE = '#0000ff';
const DESK2D_DASH = [12 * 0.15875, 6 * 0.15875];

const base = { layer: '0', color: BLUE, linetype: 'DASHED' as const, lineweight: 0.25, ltscale: 1 };
const line = (id: string, x1: number, x2: number, y = 0, extra: Partial<CadEntity> = {}): CadEntity =>
  ({ ...base, id, type: 'line', p1: { x: x1, y }, p2: { x: x2, y }, ...extra }) as CadEntity;

/** A drawing opened from DXF (only the header matters here). */
function dxfDoc(header: Record<string, string | number>, insunits = 4): CadDocument {
  const vars = Object.entries(header).flatMap(([k, v]) => ['9', k, typeof v === 'string' ? '1' : Number.isInteger(v) && k !== '$LTSCALE' ? '70' : '40', String(v)]);
  const text = ['0', 'SECTION', '2', 'HEADER', '9', '$ACADVER', '1', 'AC1015', '9', '$INSUNITS', '70', String(insunits), ...vars, '0', 'ENDSEC', '0', 'EOF'].join('\n');
  const doc = parseDxf(text, 'linetypes.dxf');
  doc.entities = [];
  return doc;
}

function desk2dDoc(units: CadUnit = 'mm'): CadDocument {
  const doc = createBlankDocument('linetypes', units);
  doc.entities = [];
  return doc;
}

function sheet(doc: CadDocument, scale: number, extra: Partial<LayoutConfig> = {}): LayoutConfig {
  const layout: LayoutConfig = {
    ...doc.layouts[0], paperSize: 'A3', orientation: 'landscape', scale, viewports: [], paperEntities: [],
    showTitleBlock: false, monochrome: false, autoDarkenLightColors: false, ...extra,
  };
  doc.layouts = [layout];
  return layout;
}

const viewport = (id: string, x: number, scale: number, camX: number): PaperViewport => ({
  id, x, y: 40, width: 150, height: 150, camera: { x: camX, y: 0, zoom: 1 }, scale, locked: false, frozenLayers: [],
});

/** Every dash pattern (in mm) the PDF sets with the BLUE pen; full lines (the block's own pen) are left out. */
function pdfDashesMm(doc: CadDocument, layout: LayoutConfig): number[][] {
  const raw = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, layout));
  const out: number[][] = [];
  for (const m of raw.matchAll(/0 0 1 RG 0 0 1 rg\n[\d.]+ w\n\[([^\]]*)\] 0 d/g)) {
    if (m[1].trim()) out.push(m[1].trim().split(/\s+/).map((v) => Number(v) / PT_PER_MM));
  }
  return out;
}

function expectDash(actual: number[] | undefined, want: number[], tol = 0.01): void {
  expect(actual, 'a dash array').toBeDefined();
  expect(actual!.length).toBe(want.length);
  actual!.forEach((v, i) => expect(v).toBeCloseTo(want[i], tol < 0.01 ? 3 : 2));
}

/** Screen dashes: the batcher keeps the pattern within 0.02 % (quantised scale), so compare relatively. */
function expectScreenDash(actual: number[] | undefined, want: number[]): void {
  expect(actual, 'a dash array').toBeDefined();
  expect(actual!.length).toBe(want.length);
  actual!.forEach((v, i) => expect(Math.abs(v / want[i] - 1)).toBeLessThan(5e-4));
}

/** Canvas strokes in BLUE: dash pattern in drawing units (px ÷ zoom) and the number of subpaths in that stroke. */
function screenStrokes(doc: CadDocument, zoom: number): Array<{ dash: number[]; subpaths: number }> {
  const state: Record<string, unknown> = { strokeStyle: '#000', fillStyle: '#000', lineWidth: 1, globalAlpha: 1, font: '10px sans-serif' };
  let dash: number[] = [];
  let subpaths = 0;
  const saved: number[][] = [];
  const out: Array<{ dash: number[]; subpaths: number }> = [];
  const ctx: Record<string, unknown> = {
    save: () => saved.push(dash),
    restore: () => { dash = saved.pop() ?? []; },
    setTransform: () => {}, resetTransform: () => {}, translate: () => {}, scale: () => {}, rotate: () => {}, transform: () => {},
    beginPath: () => { subpaths = 0; },
    moveTo: () => { subpaths++; },
    lineTo: () => {}, bezierCurveTo: () => {}, quadraticCurveTo: () => {}, closePath: () => {},
    arc: () => {}, ellipse: () => {}, rect: () => { subpaths++; },
    stroke: () => {
      if (String(state.strokeStyle).toLowerCase() === BLUE) out.push({ dash: dash.map((d) => d / zoom), subpaths });
    },
    fill: () => {}, fillText: () => {}, strokeText: () => {},
    measureText: (t: string) => ({ width: t.length * 5, actualBoundingBoxAscent: 7, actualBoundingBoxDescent: 2, actualBoundingBoxLeft: 0, actualBoundingBoxRight: t.length * 5 }),
    setLineDash: (d: number[]) => { dash = [...d]; },
    getLineDash: () => dash,
    clip: () => {}, fillRect: () => {}, strokeRect: () => {}, clearRect: () => {}, drawImage: () => {},
    createLinearGradient: () => ({ addColorStop: () => {} }), createRadialGradient: () => ({ addColorStop: () => {} }), createPattern: () => null,
  };
  const proxy = new Proxy(ctx, {
    get: (t, k: string) => (k in t ? t[k] : state[k]),
    set: (t, k: string, v) => { if (k in t) t[k] = v; else state[k] = v; return true; },
  });
  doc.camera = { x: 0, y: 0, zoom };
  doc.settings.gridVisible = false;
  renderCadScene(proxy as unknown as CanvasRenderingContext2D, 1600, 1000, doc, {
    theme: 'light', selectedIds: new Set(), hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [],
    rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
    basePoint: null, activeCommand: null, showCrosshair: false,
  });
  return out;
}

function svgDashes(doc: CadDocument): number[][] {
  const svg = exportDocumentToSvg(doc, { theme: 'light', background: false });
  return [...svg.matchAll(/stroke-dasharray="([^"]*)"/g)].map((m) => m[1].split(/[\s,]+/).map(Number));
}

const dxfHeaderValue = (dxf: string, name: string): number => {
  const lines = dxf.split(/\r?\n/).map((l) => l.trim());
  const i = lines.indexOf(name);
  expect(i, name).toBeGreaterThan(-1);
  return Number(lines[i + 2]);
};

describe('linjetype-skala-02 · PDF (D = DXF/DWG drawing, N = Desk2D drawing)', () => {
  it('D1: DXF, LTSCALE 1, printed 1:1 → 12 / 6 mm', () => {
    const doc = dxfDoc({ $LTSCALE: 1 });
    doc.entities = [line('a', 0, 100)];
    expectDash(pdfDashesMm(doc, sheet(doc, 1))[0], [12, 6]);
  });

  it('D2: DXF, LTSCALE 50, printed 1:50 → 12 / 6 mm', () => {
    const doc = dxfDoc({ $LTSCALE: 50 });
    doc.entities = [line('a', 0, 5000)];
    expectDash(pdfDashesMm(doc, sheet(doc, 50))[0], [12, 6]);
  });

  it('D3: DXF, LTSCALE 1, printed 1:50 → 0.24 / 0.12 mm', () => {
    const doc = dxfDoc({ $LTSCALE: 1 });
    doc.entities = [line('a', 0, 5000)];
    expectDash(pdfDashesMm(doc, sheet(doc, 50))[0], [0.24, 0.12], 0.001);
  });

  it('D4: DXF, object scale 0.5 → 6 / 3 mm', () => {
    const doc = dxfDoc({ $LTSCALE: 1 });
    doc.entities = [line('a', 0, 100, 0, { ltscale: 0.5 })];
    expectDash(pdfDashesMm(doc, sheet(doc, 1))[0], [6, 3]);
  });

  // dxf-doerbue-stiplet-01: the block's scale does not grow the pattern (measured in the AutoCAD LT console).
  it('D5: DXF, block inserted at scale 2 → 12 / 6 mm', () => {
    const doc = dxfDoc({ $LTSCALE: 1 });
    doc.blocks.B = { name: 'B', basePoint: { x: 0, y: 0 }, entities: [line('b1', 0, 50)] };
    doc.entities = [{ id: 'i', type: 'insert', layer: '0', color: BLUE, linetype: 'BYLAYER', lineweight: -1, ltscale: 1, blockName: 'B', position: { x: 0, y: 0 }, scaleX: 2, scaleY: 2, rotation: 0 } as CadEntity];
    expectDash(pdfDashesMm(doc, sheet(doc, 1))[0], [12, 6]);
  });

  it('D6: DXF in metres, LTSCALE 1, printed 1:100 → 12 m in the drawing = 120 / 60 mm', () => {
    const doc = dxfDoc({ $LTSCALE: 1 }, 6);
    expect(doc.settings.units).toBe('m');
    doc.entities = [line('a', 0, 30)];
    expectDash(pdfDashesMm(doc, sheet(doc, 100))[0], [120, 60]);
  });

  it('D7: DXF sheet with viewports 1:50 and 1:20, PSLTSCALE 1 → 12 / 6 mm in both', () => {
    const doc = dxfDoc({ $LTSCALE: 1, $PSLTSCALE: 1 });
    doc.entities = [line('a', -2000, 2000)];
    const dashes = pdfDashesMm(doc, sheet(doc, 0, { viewports: [viewport('v50', 20, 50, 0), viewport('v20', 220, 20, 0)] }));
    expect(dashes.length).toBe(2);
    for (const d of dashes) expectDash(d, [12, 6]);
  });

  it('D8: PSLTSCALE 0, LTSCALE 50 → 12 mm at 1:50 and 30 mm at 1:20', () => {
    const doc = dxfDoc({ $LTSCALE: 50, $PSLTSCALE: 0 });
    doc.entities = [line('a', -2000, 2000)];
    const dashes = pdfDashesMm(doc, sheet(doc, 0, { viewports: [viewport('v50', 20, 50, 0), viewport('v20', 220, 20, 0)] }));
    expect(dashes.length).toBe(2);
    expectDash(dashes[0], [12, 6]);
    expectDash(dashes[1], [30, 15]);
  });

  it('D9: DXF paper-space object → 12 / 6 mm', () => {
    const doc = dxfDoc({ $LTSCALE: 1 });
    const layout = sheet(doc, 0, { paperEntities: [line('p', 20, 200, 100)] });
    expectDash(pdfDashesMm(doc, layout)[0], [12, 6]);
  });

  it('D10: MSLTSCALE 1 with CANNOSCALE 1:50, LTSCALE 1, printed 1:50 → 12 / 6 mm', () => {
    const doc = dxfDoc({ $LTSCALE: 1, $MSLTSCALE: 1, $CANNOSCALE: '1:50' });
    doc.entities = [line('a', 0, 5000)];
    expectDash(pdfDashesMm(doc, sheet(doc, 50))[0], [12, 6]);
  });

  it('N1–N3: Desk2D drawing, LTSCALE 1, at 1:1, 1:50 and Fit → 1.905 / 0.953 mm (unchanged)', () => {
    for (const scale of [1, 50, 0]) {
      const doc = desk2dDoc();
      doc.entities = [line('a', 0, scale === 50 ? 5000 : 100)];
      expectDash(pdfDashesMm(doc, sheet(doc, scale))[0], DESK2D_DASH, 0.001);
    }
  });

  it('N4: Desk2D sheet with viewports 1:50 and 1:20 → 1.905 mm in both (unchanged)', () => {
    const doc = desk2dDoc();
    doc.entities = [line('a', -2000, 2000)];
    const dashes = pdfDashesMm(doc, sheet(doc, 0, { viewports: [viewport('v50', 20, 50, 0), viewport('v20', 220, 20, 0)] }));
    expect(dashes.length).toBe(2);
    for (const d of dashes) expectDash(d, DESK2D_DASH, 0.001);
  });

  it('N5: Desk2D LTSCALE 2 and object scale 2 → 3.81 mm; a scaled block keeps 1.905 mm (unchanged)', () => {
    const a = desk2dDoc();
    a.settings.ltscale = 2;
    a.entities = [line('a', 0, 100)];
    expectDash(pdfDashesMm(a, sheet(a, 1))[0], [3.81, 1.905], 0.001);
    const b = desk2dDoc();
    b.entities = [line('a', 0, 100, 0, { ltscale: 2 })];
    expectDash(pdfDashesMm(b, sheet(b, 1))[0], [3.81, 1.905], 0.001);
    const c = desk2dDoc();
    c.blocks.B = { name: 'B', basePoint: { x: 0, y: 0 }, entities: [line('b1', 0, 50)] };
    c.entities = [{ id: 'i', type: 'insert', layer: '0', color: BLUE, linetype: 'BYLAYER', lineweight: -1, ltscale: 1, blockName: 'B', position: { x: 0, y: 0 }, scaleX: 2, scaleY: 2, rotation: 0 } as CadEntity];
    expectDash(pdfDashesMm(c, sheet(c, 1))[0], DESK2D_DASH, 0.001);
  });
  it('N6: Desk2D DASHDOT keeps its 0.8 pt dot floor (0.282 mm) as before; a DXF dot stays 1.5 mm', () => {
    const a = desk2dDoc();
    a.entities = [line('a', 0, 5000, 0, { linetype: 'DASHDOT' } as Partial<CadEntity>)];
    expectDash(pdfDashesMm(a, sheet(a, 50))[0], [12 * 0.15875, 4 * 0.15875, 0.8 / (72 / 25.4), 4 * 0.15875], 0.001);
    const b = dxfDoc({ $LTSCALE: 1 });
    b.entities = [line('a', 0, 100, 0, { linetype: 'DASHDOT' } as Partial<CadEntity>)];
    expectDash(pdfDashesMm(b, sheet(b, 1))[0], [12, 4, 1.5, 4]);
  });
});

describe('linjetype-skala-02 · screen, SVG, DXF and saving', () => {
  it('S1: a DXF drawing shows the PDF pattern relative to the geometry (12 and 600 drawing units)', () => {
    const a = dxfDoc({ $LTSCALE: 1 });
    a.entities = [line('a', -100, 100)];
    expectScreenDash(screenStrokes(a, 4)[0]?.dash, [12, 6]);
    const b = dxfDoc({ $LTSCALE: 50 });
    b.entities = [line('a', -5000, 5000)];
    expectScreenDash(screenStrokes(b, 0.1)[0]?.dash, [600, 300]);
  });

  it('S2: a Desk2D drawing shows the pattern as printed at its scale (sheet 1:50, annotation scale 1:20)', () => {
    const doc = desk2dDoc();
    doc.entities = [line('a', -5000, 5000)];
    sheet(doc, 50);
    expectScreenDash(screenStrokes(doc, 0.2)[0]?.dash, DESK2D_DASH.map((d) => d * 50));
    doc.settings.annotativeScale = 20;
    expectScreenDash(screenStrokes(doc, 0.2)[0]?.dash, DESK2D_DASH.map((d) => d * 20));
  });

  it('S3: a pattern shorter than 4 px on screen is drawn as a full line', () => {
    const doc = dxfDoc({ $LTSCALE: 1 });
    doc.entities = [line('a', -5000, 5000)];
    const strokes = screenStrokes(doc, 0.1); // 18 units → 1.8 px
    expect(strokes.length).toBeGreaterThan(0);
    expect(strokes[0].dash).toEqual([]);
  });

  it('S4: arcs, circles, ellipses, splines and polylines keep one pattern along the whole object', () => {
    const doc = dxfDoc({ $LTSCALE: 1 });
    doc.entities = [
      { ...base, id: 'e', type: 'ellipse', center: { x: 0, y: 0 }, rx: 150, ry: 60, rotation: 0 } as unknown as CadEntity,
    ];
    const ell = screenStrokes(doc, 4);
    expect(ell.length).toBe(1);
    expect(ell[0].dash.length).toBe(2);
    expect(ell[0].subpaths).toBe(1);
    doc.entities = [
      { ...base, id: 's', type: 'spline', mode: 'cv', degree: 3, points: [{ x: -100, y: 0 }, { x: -40, y: 80 }, { x: 40, y: -80 }, { x: 100, y: 0 }], closed: false } as unknown as CadEntity,
    ];
    const spl = screenStrokes(doc, 4);
    expect(spl.length).toBe(1);
    expect(spl[0].subpaths).toBe(1);
    doc.entities = [
      { ...base, id: 'p', type: 'polyline', closed: false, vertices: [{ x: -100, y: 0, bulge: 0 }, { x: 0, y: 0, bulge: 1 }, { x: 100, y: 0, bulge: 0 }, { x: 100, y: 80, bulge: 0 }] } as unknown as CadEntity,
    ];
    const pl = screenStrokes(doc, 4);
    expect(pl.length).toBe(1);
    expect(pl[0].subpaths).toBe(1);
    doc.entities = [
      { ...base, id: 'c', type: 'circle', center: { x: 0, y: 0 }, radius: 80 } as unknown as CadEntity,
      { ...base, id: 'r', type: 'arc', center: { x: 0, y: 0 }, radius: 100, startAngle: 0, endAngle: 2, clockwise: false } as unknown as CadEntity,
    ];
    const arcs = screenStrokes(doc, 4);
    expect(arcs.length).toBe(1);
    expect(arcs[0].subpaths).toBe(2); // one subpath per object
    expectScreenDash(arcs[0].dash, [12, 6]);
  });

  it('V1/V2: SVG dash arrays are drawing units (DXF: 12 6 × LTSCALE × object scale; Desk2D: as on screen)', () => {
    const a = dxfDoc({ $LTSCALE: 2 });
    a.entities = [line('a', 0, 100, 0, { ltscale: 0.5 })];
    expectDash(svgDashes(a)[0], [12, 6]);
    const b = desk2dDoc();
    b.entities = [line('a', 0, 5000)];
    sheet(b, 50);
    expectDash(svgDashes(b)[0], DESK2D_DASH.map((d) => d * 50), 0.001);
  });

  it('X1: DXF keeps LTYPE 12 / -6 and the object scale; LTSCALE is the DXF one, or the Desk2D pattern at its scale', () => {
    const a = dxfDoc({ $LTSCALE: 50 });
    a.entities = [line('a', 0, 100, 0, { ltscale: 0.5 })];
    const outA = writeDxf(a);
    expect(dxfHeaderValue(outA, '$LTSCALE')).toBeCloseTo(50, 9);
    expect(outA).toMatch(/\n\s*2\r?\n\s*DASHED\r?\n[\s\S]*?\n\s*49\r?\n\s*12(\.0+)?\r?\n[\s\S]*?\n\s*49\r?\n\s*-6(\.0+)?\r?\n/);
    expect(outA).toMatch(/\n\s*48\r?\n\s*0\.5\r?\n/);
    const b = desk2dDoc();
    b.entities = [line('a', 0, 5000)];
    sheet(b, 50);
    expect(dxfHeaderValue(writeDxf(b), '$LTSCALE')).toBeCloseTo(0.15875 * 50, 9);
  });

  it('R1: saving and reopening keeps LTSCALE, the object scale and the rule (.f2d and DXF)', () => {
    const a = dxfDoc({ $LTSCALE: 50, $PSLTSCALE: 0 });
    a.entities = [line('a', 0, 100, 0, { ltscale: 0.5 })];
    const f2d = deserializeProject(serializeProject(a));
    expect(f2d.settings.ltscale).toBe(50);
    expect(f2d.settings.linetypeUnits).toBe('drawing');
    expect(f2d.settings.psltscale).toBe(false);
    expect(f2d.entities[0].ltscale).toBe(0.5);
    const dxf = parseDxf(writeDxf(a), 'again.dxf');
    expect(dxf.settings.ltscale).toBe(50);
    expect(dxf.settings.psltscale).toBe(false);
    expect(dxf.entities[0].ltscale).toBe(0.5);
    const m = dxfDoc({ $LTSCALE: 1, $MSLTSCALE: 1, $CANNOSCALE: '1:50' });
    m.entities = [line('a', 0, 100)];
    expect(parseDxf(writeDxf(m), 'm.dxf').settings.linetypeModelScale).toBe(50);
    const n = desk2dDoc();
    n.settings.ltscale = 2;
    const back = deserializeProject(serializeProject(n));
    expect(back.settings.ltscale).toBe(2);
    expect(back.settings.linetypeUnits).toBeUndefined();
  });

  it('an older .f2d without the rule keeps printing the Desk2D pattern', () => {
    const doc = desk2dDoc();
    doc.entities = [line('a', 0, 5000)];
    const old = JSON.parse(serializeProject(doc));
    delete old.settings?.linetypeUnits;
    const reopened = deserializeProject(JSON.stringify(old));
    expectDash(pdfDashesMm(reopened, sheet(reopened, 50))[0], DESK2D_DASH, 0.001);
  });
});
