import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createJoggedRadiusDim,
  dimensionInspectionFrame,
  documentBBox,
  entityBBox,
  makeBaseProps,
  type CadDocument,
  type DimensionEntity,
} from '@core/index';
import { polarPoint } from '@geom/index';
import { exportDocumentToPdf } from '@export/pdfExporter';

function makeBracketWithR420TopArc(): CadDocument {
  const doc = createBlankDocument();
  doc.settings.units = 'mm';
  // 180 x 110 mm bracket whose top edge is an R420 arc centered far below at (90, -310)
  const center = { x: 90, y: -310 };
  const r = 420;
  const a1 = Math.atan2(100 - center.y, 180 - center.x);
  const a2 = Math.atan2(100 - center.y, 0 - center.x);
  doc.entities.push(
    { ...makeBaseProps(doc), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 180, y: 0 } },
    { ...makeBaseProps(doc), type: 'line', p1: { x: 0, y: 0 }, p2: { x: 0, y: 100 } },
    { ...makeBaseProps(doc), type: 'line', p1: { x: 180, y: 0 }, p2: { x: 180, y: 100 } },
    { ...makeBaseProps(doc), type: 'arc', center, radius: r, startAngle: a1, endAngle: a2 },
  );
  return doc;
}

describe('Commit A: Dimension & leader extents follow drawn geometry, never far construction centers', () => {
  it('DIMJOGGED on a large R420 arc excludes the far center (90,-310) from entityBBox, documentBBox, and PDF Fit scale', () => {
    const baseDoc = makeBracketWithR420TopArc();
    const baseBox = documentBBox(baseDoc);
    expect(baseBox.minY).toBeCloseTo(0, 3);
    expect(baseBox.maxY).toBeCloseTo(110, 1);

    const doc = makeBracketWithR420TopArc();
    const jogDim = createJoggedRadiusDim(doc, { x: 90, y: -310 }, { x: 90, y: 110 }, { x: 75, y: 70 }, { x: 82, y: 95 });
    doc.entities.push(jogDim);

    const dimBox = entityBBox(jogDim, doc);
    // Drawn geometry lives between y=70 and y=110 (never down at y=-310!)
    expect(dimBox.minY).toBeGreaterThan(50);
    expect(dimBox.maxY).toBeLessThan(125);

    const fullBox = documentBBox(doc);
    expect(fullBox.minY).toBeGreaterThanOrEqual(-5);
    expect(fullBox.maxY).toBeLessThan(125);

    // Real Vector PDF Fit-to-Paper on A3 Landscape (420x297 mm) must NOT shrink the 180x110 part!
    const a3Fit = { ...doc.layouts[0], paperSize: 'A3' as const, orientation: 'landscape' as const, showTitleBlock: true };
    const measureBottomSpanPt = (d: CadDocument): number => {
      const pdf = new TextDecoder().decode(exportDocumentToPdf(d, a3Fit));
      const strokes = [...pdf.matchAll(/^([-\d.]+) ([-\d.]+) m ([-\d.]+) ([-\d.]+) l S$/gm)];
      return Math.max(...strokes.map((m) => Math.hypot(Number(m[3]) - Number(m[1]), Number(m[4]) - Number(m[2]))));
    };
    const spanBase = measureBottomSpanPt(baseDoc);
    const spanWithJog = measureBottomSpanPt(doc);
    // Without the fix, spanWithJog shrank to ~35% of spanBase! With the fix they match closely.
    expect(spanWithJog).toBeGreaterThan(spanBase * 0.85);
  });

  it('DIMARC on a large R420 arc excludes the far center (90,-310) from entityBBox and documentBBox', () => {
    const doc = makeBracketWithR420TopArc();
    const center = { x: 90, y: -310 };
    const p2 = { x: 180, y: 100 };
    const p3 = { x: 0, y: 100 };
    const arcDim: DimensionEntity = {
      ...makeBaseProps(doc),
      type: 'dimension',
      dimType: 'arcLength',
      p1: center,
      p2,
      p3,
      textPos: { x: 90, y: 122 },
    };
    doc.entities.push(arcDim);

    const dimBox = entityBBox(arcDim, doc);
    expect(dimBox.minY).toBeGreaterThan(90);
    expect(dimBox.maxY).toBeLessThan(145);

    const fullBox = documentBBox(doc);
    expect(fullBox.minY).toBeGreaterThanOrEqual(-5);
  });

  it('DIMANGULAR with far ray definition points excludes undrawn ray tips past the angular arc', () => {
    const doc = createBlankDocument();
    const angDim: DimensionEntity = {
      ...makeBaseProps(doc),
      type: 'dimension',
      dimType: 'angular',
      p1: { x: 0, y: 0 },
      p2: { x: 1000, y: 0 },
      p3: { x: 0, y: 1000 },
      textPos: polarPoint({ x: 0, y: 0 }, 30, Math.PI / 4),
    };
    const bb = entityBBox(angDim, doc);
    expect(bb.maxX).toBeLessThan(60);
    expect(bb.maxY).toBeLessThan(60);
  });

  it('includes drawn radial leader, DIMINSPECT frame, and inches/dimScale accurately in entityBBox', () => {
    const doc = createBlankDocument();
    doc.settings.units = 'in';
    doc.dimStyle.textHeight = 0.125;
    doc.dimStyle.arrowSize = 0.125;
    doc.dimStyle.extOffset = 0.0625;
    doc.dimStyle.extExtend = 0.125;

    // Inspection dimension whose wide frame extends beyond the dimension text alone
    const inspDim: DimensionEntity = {
      ...makeBaseProps(doc),
      type: 'dimension',
      dimType: 'linear',
      p1: { x: 0, y: 0 },
      p2: { x: 2, y: 0 },
      textPos: { x: 1, y: -0.5 },
      inspection: { shape: 'round', label: 'INSPECT-LONG', rate: '100%' },
    };
    const bb = entityBBox(inspDim, doc);
    const frame = dimensionInspectionFrame(inspDim, {
      value: 2,
      label: '2.00',
      dimLineStart: { x: 0, y: -0.5 },
      dimLineEnd: { x: 2, y: -0.5 },
      textPoint: { x: 1, y: -0.5 },
      textAngle: 0,
    }, doc)!;
    const frameMinX = Math.min(...frame.strokes.flat().map((p) => p.x));
    const frameMaxX = Math.max(...frame.strokes.flat().map((p) => p.x));
    expect(bb.minX).toBeLessThanOrEqual(frameMinX + 1e-4);
    expect(bb.maxX).toBeGreaterThanOrEqual(frameMaxX - 1e-4);

    // Jogged dimension in inches on an R20 arc centered at (3, -18)
    const inchJog = createJoggedRadiusDim(doc, { x: 3, y: -18 }, { x: 3, y: 2 }, { x: 2.5, y: 1.0 }, { x: 2.8, y: 1.5 });
    const inchBox = entityBBox(inchJog, doc);
    expect(inchBox.minY).toBeGreaterThan(0);
    expect(inchBox.maxY).toBeLessThan(3);
  });
});
