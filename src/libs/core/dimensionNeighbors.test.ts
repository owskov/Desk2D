import { describe, expect, it } from 'vitest';
import {
  computeDimensionGeometry,
  computeDimensionTextPos,
  computeDimensionTicks,
  createBlankDocument,
  dimensionTextMiddle,
  estimateTextWidth,
  getEntityGrips,
  makeBaseProps,
  resolveDimStyle,
  runPreExportCheck,
  type CadDocument,
  type CadEntity,
  type ComputedDimension,
  type DimensionEntity,
  type DimStyle,
} from '@core/index';
import type { Point2D } from '@geom/index';
import { parseDxf } from '@dxf/parser';
import { writeDxf } from '@dxf/writer';
import { writeDwgR2000 } from '../dwg/r2000Writer';
import { parseDwg } from '../dwg/reader';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { exportMultiLayoutPdf } from '../export/multiPagePdf';
import { exportDocumentToSvg } from '../export/svgExporter';
import { renderCadScene, renderPaperSpaceLayout, type RenderOverlayState } from '../renderer/canvasRenderer';

const H = 2.5;

function isoDoc(style: Partial<DimStyle> = {}): CadDocument {
  const doc = createBlankDocument('Neighbors');
  doc.dimStyle = {
    ...doc.dimStyle,
    name: 'ISO-25',
    textHeight: H,
    arrowSize: 2.5,
    extOffset: 0.625,
    extExtend: 1.25,
    precision: 2,
    ...style,
  };
  doc.dimStyles = [doc.dimStyle];
  return doc;
}

function makeDim(doc: CadDocument, d: Partial<DimensionEntity>): DimensionEntity {
  return {
    ...makeBaseProps(doc),
    id: d.id ?? 'd',
    type: 'dimension',
    dimType: 'linear',
    linearDir: 'horizontal',
    p1: { x: 0, y: 0 },
    p2: { x: 4, y: 0 },
    textPos: { x: 2, y: 15 },
    ...d,
  } as DimensionEntity;
}

interface Obb {
  cx: number;
  cy: number;
  ux: number;
  uy: number;
  hw: number;
  hh: number;
}

function textObb(dim: DimensionEntity, g: ComputedDimension, doc: CadDocument): Obb {
  const ds = resolveDimStyle(dim, doc);
  const sc = dim.dimScale ?? ds.scale ?? 1;
  const h = ds.textHeight * sc;
  const base = computeDimensionTextPos(g, h);
  const ux = Math.cos(g.textAngle);
  const uy = Math.sin(g.textAngle);
  const nx = -uy;
  const ny = ux;
  const w = Math.max(g.label.length * 0.62 * h, estimateTextWidth(g.label, h));
  return {
    cx: base.x + nx * (0.5 * h),
    cy: base.y + ny * (0.5 * h),
    ux,
    uy,
    hw: w * 0.5,
    hh: h * 0.5,
  };
}

function obbsOverlap(a: Obb, b: Obb, margin = 0): boolean {
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const axes: Array<[number, number]> = [
    [a.ux, a.uy],
    [-a.uy, a.ux],
    [b.ux, b.uy],
    [-b.uy, b.ux],
  ];
  for (const [ax, ay] of axes) {
    const distProj = Math.abs(dx * ax + dy * ay);
    const ra = (a.hw + margin) * Math.abs(a.ux * ax + a.uy * ay) + (a.hh + margin) * Math.abs(-a.uy * ax + a.ux * ay);
    const rb = (b.hw + margin) * Math.abs(b.ux * ax + b.uy * ay) + (b.hh + margin) * Math.abs(-b.uy * ax + b.ux * ay);
    if (distProj >= ra + rb - 1e-6) return false;
  }
  return true;
}

function segmentHitsObb(p1: Point2D, p2: Point2D, box: Obb, pad = 0): boolean {
  const lx1 = (p1.x - box.cx) * box.ux + (p1.y - box.cy) * box.uy;
  const ly1 = (p1.x - box.cx) * -box.uy + (p1.y - box.cy) * box.ux;
  const lx2 = (p2.x - box.cx) * box.ux + (p2.y - box.cy) * box.uy;
  const ly2 = (p2.x - box.cx) * -box.uy + (p2.y - box.cy) * box.ux;
  const dx = lx2 - lx1;
  const dy = ly2 - ly1;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  const hw = box.hw + pad;
  const hh = box.hh + pad;
  return clip(-dx, lx1 + hw) && clip(dx, hw - lx1) && clip(-dy, ly1 + hh) && clip(dy, hh - ly1) && t0 <= t1;
}

/** Verify no dimension text covers any neighbor's text, arrows, extension lines, or is crossed by a neighbor's leader. */
function assertNoNeighborCollisions(doc: CadDocument, dims: DimensionEntity[]): void {
  const computed = dims.map((d) => ({ dim: d, g: computeDimensionGeometry(d, doc), box: textObb(d, computeDimensionGeometry(d, doc), doc) }));
  for (let i = 0; i < computed.length; i++) {
    const a = computed[i];
    for (let j = 0; j < computed.length; j++) {
      if (i === j) continue;
      const b = computed[j];
      expect(obbsOverlap(a.box, b.box), `Text ${a.dim.id} (${a.g.label}) overlaps text ${b.dim.id} (${b.g.label})`).toBe(false);
      if (b.g.ext1Start && b.g.ext1End) {
        expect(segmentHitsObb(b.g.ext1Start, b.g.ext1End, a.box), `Text ${a.dim.id} covers ext1 of ${b.dim.id}`).toBe(false);
      }
      if (b.g.ext2Start && b.g.ext2End) {
        expect(segmentHitsObb(b.g.ext2Start, b.g.ext2End, a.box), `Text ${a.dim.id} covers ext2 of ${b.dim.id}`).toBe(false);
      }
      for (const tk of computeDimensionTicks(b.dim, b.g, doc)) {
        if (tk.kind === 'arrow') {
          for (let k = 0; k < 3; k++) {
            expect(segmentHitsObb(tk.triangle[k], tk.triangle[(k + 1) % 3], a.box), `Text ${a.dim.id} covers arrow of ${b.dim.id}`).toBe(false);
          }
        }
      }
      for (const [s1, s2] of b.g.extraLines ?? []) {
        expect(segmentHitsObb(s1, s2, a.box), `Stroke of ${b.dim.id} crosses text of ${a.dim.id}`).toBe(false);
      }
    }
  }
}

const R = (n: number) => Math.round(n * 1e3) / 1e3;
const P = (p: Point2D) => [R(p.x), R(p.y)];

function noopCtx(): CanvasRenderingContext2D {
  const noop = () => {};
  const ctx: Record<string, unknown> = {
    save: noop,
    restore: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    clip: noop,
    stroke: noop,
    fill: noop,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    fillText: noop,
    strokeText: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    setTransform: noop,
    setLineDash: noop,
    measureText: (t: string) => ({ width: t.length * 7, actualBoundingBoxAscent: 7, actualBoundingBoxDescent: 2 }),
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '10px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

describe('narrow neighboring dimension labels (maal-naboer-01)', () => {
  it('places two side-by-side narrow horizontal dimensions (4.00 and 6.00) on their free sides without colliding', () => {
    const doc = isoDoc();
    const d1 = makeDim(doc, { id: 'd1', p1: { x: 0, y: 0 }, p2: { x: 4, y: 0 }, textPos: { x: 2, y: 15 } });
    const d2 = makeDim(doc, { id: 'd2', p1: { x: 4, y: 0 }, p2: { x: 10, y: 0 }, textPos: { x: 7, y: 15 } });
    doc.entities = [d1, d2];

    const g1 = computeDimensionGeometry(d1, doc);
    const g2 = computeDimensionGeometry(d2, doc);
    expect(g1.textPoint.x).toBeLessThan(0);
    expect(g2.textPoint.x).toBeGreaterThan(10);
    assertNoNeighborCollisions(doc, [d1, d2]);
  });

  it('resolves a chain of 3 and 6 narrow dimensions using free sides and short leaders without overlaps', () => {
    for (const count of [3, 6]) {
      const doc = isoDoc();
      const dims: DimensionEntity[] = [];
      for (let i = 0; i < count; i++) {
        dims.push(makeDim(doc, {
          id: `c${i}`,
          p1: { x: i * 4, y: 0 },
          p2: { x: (i + 1) * 4, y: 0 },
          textPos: { x: i * 4 + 2, y: 15 },
        }));
      }
      doc.entities = dims;
      const gFirst = computeDimensionGeometry(dims[0], doc);
      const gLast = computeDimensionGeometry(dims[count - 1], doc);
      expect(gFirst.textPoint.x).toBeLessThan(0);
      expect(gLast.textPoint.x).toBeGreaterThan(count * 4);
      // Middle dimension must lift above the line with a leader.
      const gMid = computeDimensionGeometry(dims[1], doc);
      expect(gMid.textPoint.y).toBeGreaterThan(15 + H);
      expect((gMid.extraLines ?? []).length).toBeGreaterThanOrEqual(2);
      assertNoNeighborCollisions(doc, dims);
    }
  });

  it('avoids a neighboring wide dimension and stacked baseline extension lines', () => {
    const doc = isoDoc();
    const narrow = makeDim(doc, { id: 'n', p1: { x: 0, y: 0 }, p2: { x: 4, y: 0 }, textPos: { x: 2, y: 15 } });
    const wide = makeDim(doc, { id: 'w', p1: { x: 4, y: 0 }, p2: { x: 54, y: 0 }, textPos: { x: 29, y: 15 } });
    doc.entities = [narrow, wide];
    expect(computeDimensionGeometry(narrow, doc).textPoint.x).toBeLessThan(0);
    assertNoNeighborCollisions(doc, [narrow, wide]);

    const doc2 = isoDoc();
    const base1 = makeDim(doc2, { id: 'b1', p1: { x: 0, y: 0 }, p2: { x: 4, y: 0 }, textPos: { x: 2, y: 15 } });
    const base2 = makeDim(doc2, { id: 'b2', p1: { x: 0, y: 0 }, p2: { x: 12, y: 0 }, textPos: { x: 6, y: 30 } });
    doc2.entities = [base1, base2];
    expect(computeDimensionGeometry(base1, doc2).textPoint.x).toBeLessThan(0);
    assertNoNeighborCollisions(doc2, [base1, base2]);
  });

  it('handles vertical and oblique aligned narrow chains and lifts away from the part', () => {
    // Vertical chain on the right of a part (x=0), dim line at x=15
    const vDoc = isoDoc();
    const vDims = [0, 1, 2].map((i) =>
      makeDim(vDoc, {
        id: `v${i}`,
        linearDir: 'vertical',
        p1: { x: 0, y: i * 4 },
        p2: { x: 0, y: (i + 1) * 4 },
        textPos: { x: 15, y: i * 4 + 2 },
      }),
    );
    vDoc.entities = vDims;
    assertNoNeighborCollisions(vDoc, vDims);
    // Middle vertical dim lifts to +x (away from part at x=0)
    expect(computeDimensionGeometry(vDims[1], vDoc).textPoint.x).toBeGreaterThan(15 + H);

    // Oblique aligned chain at 30 deg
    const aDoc = isoDoc();
    const rad = Math.PI / 6;
    const ux = Math.cos(rad);
    const uy = Math.sin(rad);
    const nx = -uy;
    const ny = ux;
    const aDims = [0, 1, 2].map((i) =>
      makeDim(aDoc, {
        id: `a${i}`,
        dimType: 'aligned',
        linearDir: undefined,
        p1: { x: ux * i * 4, y: uy * i * 4 },
        p2: { x: ux * (i + 1) * 4, y: uy * (i + 1) * 4 },
        textPos: { x: ux * (i * 4 + 2) + nx * 15, y: uy * (i * 4 + 2) + ny * 15 },
      }),
    );
    aDoc.entities = aDims;
    assertNoNeighborCollisions(aDoc, aDims);

    // Horizontal chain BELOW a part (dim line at y=-15, part at y=0): middle lifts downward (y < -15)
    const bDoc = isoDoc();
    const bDims = [0, 1, 2].map((i) =>
      makeDim(bDoc, {
        id: `b${i}`,
        p1: { x: i * 4, y: 0 },
        p2: { x: (i + 1) * 4, y: 0 },
        textPos: { x: i * 4 + 2, y: -15 },
      }),
    );
    bDoc.entities = bDims;
    expect(computeDimensionGeometry(bDims[1], bDoc).textPoint.y).toBeLessThan(-15 - H);
    assertNoNeighborCollisions(bDoc, bDims);
  });

  it('keeps an isolated single narrow dimension unchanged and never moves a user-moved value', () => {
    const solo = isoDoc();
    const dSolo = makeDim(solo, { id: 'solo', p1: { x: 0, y: 0 }, p2: { x: 1.5, y: 0 }, textPos: { x: 0, y: 10 } });
    solo.entities = [dSolo];
    const gSolo = computeDimensionGeometry(dSolo, solo);
    const w = 4 * 0.62 * H;
    expect(P(gSolo.textPoint)).toEqual([R(1.5 + 5 + 0.5 * w), 10]);

    // User-moved value stays where the user put it; its narrow neighbor avoids it
    const movedDoc = isoDoc();
    const userMoved = makeDim(movedDoc, {
      id: 'u',
      p1: { x: 0, y: 0 },
      p2: { x: 4, y: 0 },
      textPos: { x: 2, y: 15 },
      userTextPos: { x: 16, y: 15 },
    });
    const neighbor = makeDim(movedDoc, {
      id: 'nb',
      p1: { x: 4, y: 0 },
      p2: { x: 8, y: 0 },
      textPos: { x: 6, y: 15 },
    });
    movedDoc.entities = [userMoved, neighbor];
    expect(P(computeDimensionGeometry(userMoved, movedDoc).textPoint)).toEqual([16, 15]);
    // Neighbor's auto-moved text must avoid the user-moved label at (16, 15) as well as userMoved's frame
    const gU = computeDimensionGeometry(userMoved, movedDoc);
    const gNb = computeDimensionGeometry(neighbor, movedDoc);
    expect(obbsOverlap(textObb(neighbor, gNb, movedDoc), textObb(userMoved, gU, movedDoc))).toBe(false);
    assertNoNeighborCollisions(movedDoc, [userMoved, neighbor]);
  });

  it('is strictly independent of entity creation order and survives .f2d, DXF, DWG, PDF, SVG, and sheet viewport rendering identically', async () => {
    const build = (order: number[]) => {
      const doc = isoDoc();
      const specs = [
        { p1: { x: 0, y: 0 }, p2: { x: 4, y: 0 }, textPos: { x: 2, y: 15 } },
        { p1: { x: 4, y: 0 }, p2: { x: 8, y: 0 }, textPos: { x: 6, y: 15 } },
        { p1: { x: 8, y: 0 }, p2: { x: 14, y: 0 }, textPos: { x: 11, y: 15 } },
      ];
      doc.entities = order.map((idx, pos) => makeDim(doc, { id: `o_${pos}_${idx}`, ...specs[idx] }));
      const bySpan = (d: CadDocument) =>
        d.entities
          .filter((e): e is DimensionEntity => e.type === 'dimension')
          .map((e) => {
            const g = computeDimensionGeometry(e, d);
            return { key: `${R(e.p1.x)}..${R(e.p2.x)}`, text: P(g.textPoint), extra: (g.extraLines ?? []).length };
          })
          .sort((a, b) => a.key.localeCompare(b.key));
      return { doc, snap: bySpan(doc), bySpan };
    };

    const fwd = build([0, 1, 2]);
    const rev = build([2, 1, 0]);
    const mid = build([1, 2, 0]);
    expect(rev.snap).toEqual(fwd.snap);
    expect(mid.snap).toEqual(fwd.snap);

    // .f2d round-trip
    const f2dBack = deserializeProject(serializeProject(fwd.doc));
    expect(fwd.bySpan(f2dBack)).toEqual(fwd.snap);

    // DXF round-trip AND verify *D anonymous block TEXT coordinates match resolved non-colliding placement
    const dxfText = writeDxf(fwd.doc);
    const dxfBack = parseDxf(dxfText);
    expect(fwd.bySpan(dxfBack)).toEqual(fwd.snap);
    const dxfLines = dxfText.split(/\r?\n/).map((s) => s.trim());
    const blockTexts: Array<{ label: string; x: number; y: number }> = [];
    for (let i = 0; i + 1 < dxfLines.length; i += 2) {
      if (dxfLines[i] === '0' && dxfLines[i + 1] === 'TEXT') {
        let label = '';
        let x = NaN;
        let y = NaN;
        for (let j = i + 2; j + 1 < dxfLines.length && dxfLines[j] !== '0'; j += 2) {
          if (dxfLines[j] === '1') label = dxfLines[j + 1];
          else if (dxfLines[j] === '11') x = Number(dxfLines[j + 1]);
          else if (dxfLines[j] === '21') y = Number(dxfLines[j + 1]);
        }
        if (label === '4.00' || label === '6.00') blockTexts.push({ label, x, y });
      }
    }
    expect(blockTexts.length).toBe(3);
    // First 4.00 is on the left (< 0), middle 4.00 is lifted (> 18), last 6.00 is on the right (> 14)
    expect(blockTexts.some((t) => t.label === '4.00' && t.x < 0)).toBe(true);
    expect(blockTexts.some((t) => t.label === '4.00' && t.y > 18)).toBe(true);
    expect(blockTexts.some((t) => t.label === '6.00' && t.x > 14)).toBe(true);

    // DWG round-trip
    const { doc: dwgBack } = await parseDwg(writeDwgR2000(fwd.doc), 'neighbors.dwg');
    expect(fwd.bySpan(dwgBack)).toEqual(fwd.snap);

    // Paper viewport + PDF + SVG all render cleanly with the resolved non-colliding coordinates
    fwd.doc.layouts[0].viewports = [
      { id: 'vp1', x: 20, y: 40, width: 180, height: 120, scale: 1, camera: { x: 7, y: 8, zoom: 1 }, locked: false, frozenLayers: [] },
    ];
    const pdf = exportMultiLayoutPdf(fwd.doc, [fwd.doc.layouts[0].id]);
    const pdfStr = new TextDecoder('latin1').decode(pdf);
    expect(pdf.length).toBeGreaterThan(500);
    expect(pdfStr).toContain('(4.00) Tj');
    expect(pdfStr).toContain('(6.00) Tj');
    const svg = exportDocumentToSvg(fwd.doc);
    const svgTexts = [...svg.matchAll(/<text[^>]*\bx="([^"]+)"[^>]*\by="([^"]+)"[^>]*>([^<]+)<\/text>/g)].map((m) => ({
      x: Number(m[1]),
      y: Number(m[2]),
      label: m[3],
    }));
    expect(svgTexts.filter((t) => t.label === '4.00' || t.label === '6.00').length).toBe(3);
    const leftSvg = svgTexts.find((t) => t.label === '4.00' && t.x < 0);
    const rightSvg = svgTexts.find((t) => t.label === '6.00' && t.x > 14);
    expect(leftSvg).toBeDefined();
    expect(rightSvg).toBeDefined();

    // Sheet viewport rendering + zoom independence (0.25x, 2x, 20x produce identical world geometry)
    const ctx = noopCtx();
    renderPaperSpaceLayout(ctx, 1280, 800, fwd.doc, fwd.doc.layouts[0]);
    const overlay: RenderOverlayState = {
      hoveredId: null, hoveredGrip: null, activeGrip: null, previewEntities: [], rubberBands: [],
      selectionBox: null, snap: null, cursorWorld: null, cursorScreen: null, basePoint: null,
      activeCommand: null, selectedIds: new Set<string>(), theme: 'dark', showCrosshair: false,
    };
    for (const z of [0.25, 2.0, 20.0]) {
      fwd.doc.camera = { x: 7, y: 15, zoom: z };
      renderCadScene(ctx, 1280, 800, fwd.doc, overlay);
      expect(fwd.bySpan(fwd.doc)).toEqual(fwd.snap);
    }

    // Text grip sits on the resolved text middle
    const d0 = fwd.doc.entities[0] as DimensionEntity;
    const g0 = computeDimensionGeometry(d0, fwd.doc);
    const grip0 = getEntityGrips(d0, fwd.doc).find((gr) => gr.gripId === 'text')!;
    expect(P(grip0.point)).toEqual(P(dimensionTextMiddle(g0, H)));
  });

  it('handles reversed pick direction, hidden/frozen neighbors, DIMTMOVE 1 & 2 chains, and paper-space dimensions', () => {
    // Reversed p1/p2 pair: still resolves cleanly to left and right
    const revDoc = isoDoc();
    const rd1 = makeDim(revDoc, { id: 'rd1', p1: { x: 4, y: 0 }, p2: { x: 0, y: 0 }, textPos: { x: 2, y: 15 } });
    const rd2 = makeDim(revDoc, { id: 'rd2', p1: { x: 10, y: 0 }, p2: { x: 4, y: 0 }, textPos: { x: 7, y: 15 } });
    revDoc.entities = [rd1, rd2];
    expect(computeDimensionGeometry(rd1, revDoc).textPoint.x).toBeLessThan(0);
    expect(computeDimensionGeometry(rd2, revDoc).textPoint.x).toBeGreaterThan(10);
    assertNoNeighborCollisions(revDoc, [rd1, rd2]);

    // Hidden layer neighbor must NOT push a visible solo narrow dimension to the left
    const hidDoc = isoDoc();
    hidDoc.layers.push({ ...hidDoc.layers[0], name: 'HIDDEN_DIMS', visible: false, frozen: false });
    const vis = makeDim(hidDoc, { id: 'vis', p1: { x: 0, y: 0 }, p2: { x: 4, y: 0 }, textPos: { x: 2, y: 15 } });
    const hid = makeDim(hidDoc, { id: 'hid', layer: 'HIDDEN_DIMS', p1: { x: 4, y: 0 }, p2: { x: 10, y: 0 }, textPos: { x: 7, y: 15 } });
    hidDoc.entities = [vis, hid];
    expect(computeDimensionGeometry(vis, hidDoc).textPoint.x).toBeGreaterThan(4);

    // DIMTMOVE 1 and 2 chains avoid each other cleanly
    for (const textMove of [1, 2] as const) {
      const mDoc = isoDoc({ textMove });
      const mDims = [0, 1, 2].map((i) =>
        makeDim(mDoc, { id: `m${textMove}_${i}`, p1: { x: i * 4, y: 0 }, p2: { x: (i + 1) * 4, y: 0 }, textPos: { x: i * 4 + 2, y: 15 } }),
      );
      mDoc.entities = mDims;
      assertNoNeighborCollisions(mDoc, mDims);
    }

    // Paper-space narrow dimensions directly on a layout sheet also avoid each other
    const pDoc = isoDoc();
    const pd1 = makeDim(pDoc, { id: 'pd1', p1: { x: 20, y: 20 }, p2: { x: 24, y: 20 }, textPos: { x: 22, y: 35 } });
    const pd2 = makeDim(pDoc, { id: 'pd2', p1: { x: 24, y: 20 }, p2: { x: 30, y: 20 }, textPos: { x: 27, y: 35 } });
    pDoc.layouts[0].paperEntities = [pd1, pd2];
    expect(computeDimensionGeometry(pd1, pDoc).textPoint.x).toBeLessThan(20);
    expect(computeDimensionGeometry(pd2, pDoc).textPoint.x).toBeGreaterThan(30);
    assertNoNeighborCollisions(pDoc, [pd1, pd2]);
  });

  it('reports zero overlapping dimension texts in Pre-Export Check for horizontal, vertical, and oblique narrow chains (User Test R1)', () => {
    const doc = isoDoc();
    const rad = Math.atan2(10, 12);
    const ux = Math.cos(rad);
    const uy = Math.sin(rad);
    const nx = -uy;
    const ny = ux;
    const step = Math.hypot(12, 10) / 3;
    const dims: DimensionEntity[] = [
      // Horizontal 3-chain
      makeDim(doc, { id: 'h1', p1: { x: 14, y: 22 }, p2: { x: 18, y: 22 }, textPos: { x: 16, y: 28 } }),
      makeDim(doc, { id: 'h2', p1: { x: 18, y: 22 }, p2: { x: 22, y: 22 }, textPos: { x: 20, y: 28 } }),
      makeDim(doc, { id: 'h3', p1: { x: 22, y: 22 }, p2: { x: 26, y: 22 }, textPos: { x: 24, y: 28 } }),
      // Vertical 3-chain
      makeDim(doc, { id: 'v1', linearDir: 'vertical', p1: { x: 52, y: 10 }, p2: { x: 52, y: 14 }, textPos: { x: 58, y: 12 } }),
      makeDim(doc, { id: 'v2', linearDir: 'vertical', p1: { x: 52, y: 14 }, p2: { x: 52, y: 18 }, textPos: { x: 58, y: 16 } }),
      makeDim(doc, { id: 'v3', linearDir: 'vertical', p1: { x: 52, y: 18 }, p2: { x: 52, y: 22 }, textPos: { x: 58, y: 20 } }),
      // Oblique 3-chain (~39.8 deg)
      ...[0, 1, 2].map((i) =>
        makeDim(doc, {
          id: `a${i}`,
          dimType: 'aligned',
          linearDir: undefined,
          p1: { x: 40 + ux * i * step, y: uy * i * step },
          p2: { x: 40 + ux * (i + 1) * step, y: uy * (i + 1) * step },
          textPos: { x: 40 + ux * (i + 0.5) * step - nx * 6, y: uy * (i + 0.5) * step - ny * 6 },
        }),
      ),
    ];
    doc.entities = dims;
    assertNoNeighborCollisions(doc, dims);
    const dimOverlap = runPreExportCheck(doc).find((c) => c.key === 'dimOverlap');
    expect(dimOverlap?.count ?? 0).toBe(0);

    // User Test R2 minimal repro 1: isolated 4.00 at y=28 beside horizontal 3-chain at y=26
    const docB = isoDoc();
    docB.entities = [
      makeDim(docB, { id: 'iso', p1: { x: 0, y: 22 }, p2: { x: 4, y: 22 }, textPos: { x: 2, y: 28 } }),
      makeDim(docB, { id: 'c1', p1: { x: 10, y: 22 }, p2: { x: 14, y: 22 }, textPos: { x: 12, y: 26 } }),
      makeDim(docB, { id: 'c2', p1: { x: 14, y: 22 }, p2: { x: 18, y: 22 }, textPos: { x: 16, y: 26 } }),
      makeDim(docB, { id: 'c3', p1: { x: 18, y: 22 }, p2: { x: 22, y: 22 }, textPos: { x: 20, y: 26 } }),
    ];
    assertNoNeighborCollisions(docB, docB.entities as DimensionEntity[]);
    expect(runPreExportCheck(docB).find((c) => c.key === 'dimOverlap')?.count ?? 0).toBe(0);

    // User Test R2 minimal repro 2: horizontal 3-chain at y=26 beside horizontal 2-chain at y=27
    const docC = isoDoc();
    docC.entities = [
      makeDim(docC, { id: 'c1', p1: { x: 10, y: 22 }, p2: { x: 14, y: 22 }, textPos: { x: 12, y: 26 } }),
      makeDim(docC, { id: 'c2', p1: { x: 14, y: 22 }, p2: { x: 18, y: 22 }, textPos: { x: 16, y: 26 } }),
      makeDim(docC, { id: 'c3', p1: { x: 18, y: 22 }, p2: { x: 22, y: 22 }, textPos: { x: 20, y: 26 } }),
      makeDim(docC, { id: 'c4', p1: { x: 28, y: 22 }, p2: { x: 32, y: 22 }, textPos: { x: 30, y: 27 } }),
      makeDim(docC, { id: 'c5', p1: { x: 32, y: 22 }, p2: { x: 36, y: 22 }, textPos: { x: 34, y: 27 } }),
    ];
    assertNoNeighborCollisions(docC, docC.entities as DimensionEntity[]);
    expect(runPreExportCheck(docC).find((c) => c.key === 'dimOverlap')?.count ?? 0).toBe(0);
  });

  it('scales cleanly to 3,000 dimensions without panning slowdown', () => {
    const buildGridDoc = (count: number): CadDocument => {
      const doc = isoDoc();
      const entities: CadEntity[] = [];
      for (let i = 0; i < count; i++) {
        const row = Math.floor(i / 5);
        const col = i % 5;
        const x0 = col * 4 + Math.floor(row / 20) * 60;
        const y0 = (row % 20) * 40;
        entities.push(makeDim(doc, {
          id: `d${i}`,
          p1: { x: x0, y: y0 },
          p2: { x: x0 + 4, y: y0 },
          textPos: { x: x0 + 2, y: y0 + 15 },
        }));
      }
      doc.entities = entities;
      return doc;
    };

    const doc600 = buildGridDoc(600);
    const doc3000 = buildGridDoc(3000);
    const ctx = noopCtx();
    const overlay: RenderOverlayState = {
      hoveredId: null,
      hoveredGrip: null,
      activeGrip: null,
      previewEntities: [],
      rubberBands: [],
      selectionBox: null,
      snap: null,
      cursorWorld: null,
      cursorScreen: null,
      basePoint: null,
      activeCommand: null,
      selectedIds: new Set<string>(),
      theme: 'dark',
      showCrosshair: false,
    };

    // Warmup + initial layout solve on 600 vs 3000
    doc600.camera = { x: 100, y: 200, zoom: 1 };
    const t0Small = performance.now();
    renderCadScene(ctx, 1280, 800, doc600, overlay);
    const coldSmallMs = performance.now() - t0Small;

    doc3000.camera = { x: 100, y: 200, zoom: 1 };
    const t0Large = performance.now();
    renderCadScene(ctx, 1280, 800, doc3000, overlay);
    const coldLargeMs = performance.now() - t0Large;

    // 20 pan frames on 3,000 dimensions (camera pans while doc.entities stays unchanged)
    const tPanStart = performance.now();
    for (let f = 0; f < 20; f++) {
      doc3000.camera = { x: 100 + f * 25, y: 200 + f * 10, zoom: 1 };
      renderCadScene(ctx, 1280, 800, doc3000, overlay);
    }
    const panTotalMs = performance.now() - tPanStart;
    const avgPanMs = panTotalMs / 20;

    // eslint-disable-next-line no-console
    console.log(`[bench-3000-dims] cold600=${coldSmallMs.toFixed(1)}ms cold3000=${coldLargeMs.toFixed(1)}ms panAvg=${avgPanMs.toFixed(2)}ms/frame`);
    // Guard against quadratic blow-up (5x entities must stay far below 25x time)
    expect(coldLargeMs).toBeLessThan(Math.max(1500, coldSmallMs * 15));
    expect(avgPanMs).toBeLessThan(120);
  });
});
