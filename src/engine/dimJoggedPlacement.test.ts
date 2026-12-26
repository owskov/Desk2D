import { describe, expect, it } from 'vitest';
import {
  computeDimensionArrowheads,
  computeDimensionGeometry,
  computeDimensionTextPos,
  createBlankDocument,
  createJoggedRadiusDim,
  dimensionDisplayGeometry,
  estimateTextWidth,
  explodeEntity,
  makeBaseProps,
  resolveDimStyle,
  TEXT_ASCENT,
  TEXT_DESCENT,
  type CadDocument,
  type DimensionEntity,
} from '@core/index';
import { dist, type Point2D } from '@geom/index';
import { computeCommandPreview, startCommand, handleCommandPoint } from './commandRunner';
import { exportDocumentToPdf } from '@export/pdfExporter';
import { exportDocumentToSvg } from '@export/svgExporter';
import { writeDxf } from '@dxf/writer';
import { parseDxf } from '@dxf/parser';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { parseDwg } from '@dwg/reader';

function makeR420Doc(units: 'mm' | 'in' = 'mm'): CadDocument {
  const doc = createBlankDocument();
  doc.settings.units = units;
  const k = units === 'in' ? 1 / 25.4 : 1;
  if (units === 'in') {
    doc.dimStyle.textHeight = 0.125;
    doc.dimStyle.arrowSize = 0.125;
    doc.dimStyle.extOffset = 0.0625;
    doc.dimStyle.extExtend = 0.125;
  }
  const center = { x: 90 * k, y: -310 * k };
  const r = 420 * k;
  const a1 = Math.atan2(100 * k - center.y, 180 * k - center.x);
  const a2 = Math.atan2(100 * k - center.y, 0 - center.x);
  doc.entities.push({
    ...makeBaseProps(doc),
    type: 'arc',
    center,
    radius: r,
    startAngle: a1,
    endAngle: a2,
  });
  return doc;
}

function segmentEntersBox(a: Point2D, b: Point2D, box: { minX: number; minY: number; maxX: number; maxY: number }): boolean {
  for (let i = 0; i <= 40; i++) {
    const t = i / 40;
    const x = a.x + (b.x - a.x) * t;
    const y = a.y + (b.y - a.y) * t;
    if (x > box.minX && x < box.maxX && y > box.minY && y < box.maxY) return true;
  }
  return false;
}

describe('Commit B: DIMJOGGED arrowhead on arc, live preview, connected & unobstructed text', () => {
  it('keeps a distinct radial stub and radially aligned arrowhead on the arc even when textPos is above the rim', () => {
    const doc = makeR420Doc('mm');
    // DA K2 case: center (90,-310), rim (90,110), jogCenter (75,70), textPos (75,130) above rim
    const dim = createJoggedRadiusDim(doc, { x: 90, y: -310 }, { x: 90, y: 110 }, { x: 75, y: 70 }, { x: 75, y: 130 });
    const g = computeDimensionGeometry(dim, doc, true);
    expect(g.jogPath).toBeDefined();
    expect(g.jogPath!.length).toBeGreaterThanOrEqual(4);
    // First radial leg must NEVER collapse to zero length
    expect(dist(g.jogPath![0], g.jogPath![1])).toBeGreaterThan(2);

    const ds = resolveDimStyle(dim, doc);
    const heads = computeDimensionArrowheads(dim, g, ds.arrowSize);
    expect(heads).toHaveLength(1);
    // Tip must touch the arc rim at (90, 110)
    expect(dist(heads[0].tip, { x: 90, y: 110 })).toBeLessThan(1e-4);
    // Arrowhead must align along the radial vertical axis (±π/2), NOT collapse to 0° horizontal!
    const sinDir = Math.abs(Math.sin(heads[0].dirAngle));
    expect(sinDir).toBeGreaterThan(0.95);
    // Connecting leader must exist from rim toward detached external text (75,130) and stop clear of text
    expect(g.ext1Start).toBeDefined();
    expect(g.ext1End).toBeDefined();
    expect(dist(g.ext1Start!, { x: 90, y: 110 })).toBeLessThan(1e-4);
    // ... and stops before the digits (maal-hjaelpebue-02: the leader ends at the label's clearance, not 2 mm away).
    expect(dist(g.ext1End!, { x: 75, y: 130 })).toBeGreaterThan(1);
    const th = resolveDimStyle(dim, doc).textHeight;
    const tpos = computeDimensionTextPos(g, th);
    const halfW = estimateTextWidth(g.label, th) / 2;
    // The value's letters from the baseline (digits have no descenders); the leader stops DIMGAP short of them.
    const box = { minX: tpos.x - halfW, maxX: tpos.x + halfW, minY: tpos.y, maxY: tpos.y + th * TEXT_ASCENT };
    expect(segmentEntersBox(g.ext1Start!, g.ext1End!, box)).toBe(false);
  });

  it('connects text placed beyond the override center without running through the digits', () => {
    const doc = makeR420Doc('mm');
    // User Test R1 suggestion 1: textPos (60, 45) beyond override center (75, 70)
    const dim = createJoggedRadiusDim(doc, { x: 90, y: -310 }, { x: 90, y: 110 }, { x: 75, y: 70 }, { x: 60, y: 45 });
    const g = computeDimensionGeometry(dim, doc, true);
    expect(g.ext1Start).toBeDefined();
    expect(g.ext1End).toBeDefined();
    // Leader starts from the jogged path's override center (75,70) toward textPos (60,45) and stops outside text box
    expect(dist(g.ext1Start!, { x: 75, y: 70 })).toBeLessThan(1e-4);
    const th = resolveDimStyle(dim, doc).textHeight;
    const tpos = computeDimensionTextPos(g, th);
    const halfW = estimateTextWidth(g.label, th) / 2;
    const box = {
      minX: tpos.x - halfW,
      maxX: tpos.x + halfW,
      minY: tpos.y - th * TEXT_DESCENT,
      maxY: tpos.y + th * TEXT_ASCENT,
    };
    expect(segmentEntersBox(g.ext1Start!, g.ext1End!, box)).toBe(false);
  });

  it('keeps the jogged dimension line clear of the text when text sits on the jog line (SVG, PDF, DXF, DWG) without moving textPos', () => {
    const doc = makeR420Doc('mm');
    // FR K2 case: text placed directly on the jogged line between rim and override center
    const dim = createJoggedRadiusDim(doc, { x: 90, y: -310 }, { x: 90, y: 110 }, { x: 75, y: 70 }, { x: 86, y: 90 });
    const origTextPos = { ...dim.textPos };
    doc.entities.push(dim);

    const g = dimensionDisplayGeometry(dim, doc);
    expect(dim.textPos).toEqual(origTextPos);

    const th = resolveDimStyle(dim, doc).textHeight;
    const tpos = computeDimensionTextPos(g, th);
    const halfW = estimateTextWidth(g.label, th) / 2;
    const innerBox = {
      minX: tpos.x - halfW * 0.9,
      maxX: tpos.x + halfW * 0.9,
      minY: tpos.y,
      maxY: tpos.y + th * 0.9,
    };

    // SVG export must not draw any stroke segment through the R420.00 digits
    const svg = exportDocumentToSvg(doc);
    expect(svg).toContain('R420.00');
    const paths = [...svg.matchAll(/<path d="(M [^"]+)"/g)].slice(1); // skip the arc itself
    const segs: [Point2D, Point2D][] = [];
    for (const [, d] of paths) {
      const pts = [...d.matchAll(/([ML]) ([-\d.]+) ([-\d.]+)/g)].map((m) => ({ op: m[1], x: +m[2], y: -+m[3] }));
      for (let i = 1; i < pts.length; i++) {
        if (pts[i].op === 'L') segs.push([pts[i - 1], pts[i]]);
      }
    }
    expect(segs.length).toBeGreaterThan(0);
    for (const [a, b] of segs) {
      expect(segmentEntersBox(a, b, innerBox)).toBe(false);
    }

    // Exploded primitives (used by DWG R2000) must also stay clear of the text box
    const exploded = explodeEntity(dim, doc)!;
    const expSegs: [Point2D, Point2D][] = [];
    for (const e of exploded) {
      if (e.type === 'line') expSegs.push([e.p1, e.p2]);
      if (e.type === 'polyline') {
        for (let i = 1; i < e.vertices.length; i++) expSegs.push([e.vertices[i - 1], e.vertices[i]]);
      }
    }
    expect(expSegs.length).toBeGreaterThan(0);
    for (const [a, b] of expSegs) {
      expect(segmentEntersBox(a, b, innerBox)).toBe(false);
    }

    // PDF export + DXF/DWG round-trip
    const pdf = new TextDecoder().decode(exportDocumentToPdf(doc, { ...doc.layouts[0], showTitleBlock: false }));
    expect(pdf).toContain('(R420.00) Tj');
    const dxf = parseDxf(writeDxf(doc));
    expect(dxf.entities.some((e) => e.type === 'text' && e.text.includes('R420.00'))).toBe(true);
  });

  it('provides live DIMJOGGED ghost preview at both step 1 (override center) and step 2 (text location) in mm and inches', async () => {
    for (const units of ['mm', 'in'] as const) {
      const k = units === 'in' ? 1 / 25.4 : 1;
      const doc = makeR420Doc(units);
      const s0 = startCommand('DIMJOGGED', doc, new Set());
      expect(s0.nextState?.name).toBe('DIMJOGGED');

      // Step 0 -> pick arc rim
      const s1 = handleCommandPoint(s0.nextState!, { x: 90 * k, y: 110 * k }, doc, 5 * k);
      expect(s1.nextState?.step).toBe(1);

      // Live preview while moving override center
      const p1 = computeCommandPreview(s1.nextState!, { x: 75 * k, y: 70 * k }, doc);
      const dim1 = p1.entities.find((e): e is DimensionEntity => e.type === 'dimension' && e.dimType === 'jogged');
      expect(dim1).toBeDefined();
      expect(dim1!.jogPoint).toEqual({ x: 75 * k, y: 70 * k });

      // Step 1 -> pick override center
      const s2 = handleCommandPoint(s1.nextState!, { x: 75 * k, y: 70 * k }, doc, 5 * k);
      expect(s2.nextState?.step).toBe(2);

      // Live preview while moving text location
      const p2 = computeCommandPreview(s2.nextState!, { x: 82 * k, y: 95 * k }, doc);
      const dim2 = p2.entities.find((e): e is DimensionEntity => e.type === 'dimension' && e.dimType === 'jogged');
      expect(dim2).toBeDefined();
      expect(dim2!.textPos).toEqual({ x: 82 * k, y: 95 * k });

      // Step 2 -> commit and survive DWG round-trip
      const s3 = handleCommandPoint(s2.nextState!, { x: 82 * k, y: 95 * k }, doc, 5 * k);
      expect(s3.nextState).toBeNull();
      const after = s3.docPatch!(doc);
      const dwgDoc = (await parseDwg(serializeDrawingDwg(after).bytes)).doc;
      expect(dwgDoc.entities.some((e) => e.type === 'text' && e.text.startsWith('R'))).toBe(true);
    }
  });
});
