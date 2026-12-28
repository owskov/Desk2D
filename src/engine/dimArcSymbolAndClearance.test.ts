import { describe, expect, it } from 'vitest';
import {
  computeDimensionGeometry,
  createBlankDocument,
  estimateTextWidth,
  makeBaseProps,
  resolveDimStyle,
  TEXT_ASCENT,
  TEXT_DESCENT,
  type CadDocument,
  type DimensionEntity,
} from '@core/index';
import { dist, polarPoint } from '@geom/index';
import { exportDocumentToPdf } from '@export/pdfExporter';
import { exportDocumentToSvg } from '@export/svgExporter';
import { writeDxf } from '@dxf/writer';
import { parseDxf } from '@dxf/parser';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { parseDwg } from '@dwg/reader';

function makeArcDimDoc(midDeg: number, sweepDeg = 180, units: 'mm' | 'in' = 'mm', dimScale = 1, override?: string): CadDocument {
  const doc = createBlankDocument();
  doc.settings.units = units;
  const k = units === 'in' ? 1 / 25.4 : 1;
  if (units === 'in') {
    doc.dimStyle.textHeight = 0.125;
    doc.dimStyle.arrowSize = 0.125;
    doc.dimStyle.extOffset = 0.0625;
    doc.dimStyle.extExtend = 0.125;
  }
  const center = { x: 180 * k, y: 50 * k };
  const r = 35 * k;
  const startRad = ((midDeg - sweepDeg / 2) * Math.PI) / 180;
  const endRad = ((midDeg + sweepDeg / 2) * Math.PI) / 180;
  const midRad = (midDeg * Math.PI) / 180;
  doc.entities.push(
    { ...makeBaseProps(doc), type: 'arc', center, radius: r, startAngle: startRad, endAngle: endRad },
    {
      ...makeBaseProps(doc),
      type: 'dimension',
      dimType: 'arcLength',
      p1: center,
      p2: polarPoint(center, r, startRad),
      p3: polarPoint(center, r, endRad),
      textPos: polarPoint(center, 41 * k, midRad),
      ...(dimScale !== 1 ? { dimScale } : {}),
      ...(override ? { textOverride: override } : {}),
    },
  );
  return doc;
}

describe('Commit D: DIMARC true semicircular arc symbol and label clearance (af-026 regression guard)', () => {
  it.each([0, 45, 90, 135, 180, 225, 270, 315])(
    'positions DIMARC label strictly outside the dimension arc at midAngle=%i° (never straddling the arc)',
    (midDeg) => {
      const doc = makeArcDimDoc(midDeg, 180, 'mm');
      const dim = doc.entities[1] as DimensionEntity;
      const g = computeDimensionGeometry(dim, doc);
      const ds = resolveDimStyle(dim, doc);
      const th = ds.textHeight;
      const halfW = estimateTextWidth(g.label, th) / 2;
      const dimR = g.arc!.radius;

      // All 4 corners of the label box must lie strictly OUTSIDE the dimension arc radius
      const corners = [
        { x: g.textPoint.x - halfW, y: g.textPoint.y - th * TEXT_DESCENT },
        { x: g.textPoint.x + halfW, y: g.textPoint.y - th * TEXT_DESCENT },
        { x: g.textPoint.x + halfW, y: g.textPoint.y + th * TEXT_ASCENT },
        { x: g.textPoint.x - halfW, y: g.textPoint.y + th * TEXT_ASCENT },
      ];
      for (const c of corners) {
        expect(dist(g.arc!.center, c)).toBeGreaterThan(dimR + th * 0.15);
      }
    },
  );

  it('draws ⌒ as a true smooth circular arc dome (not a pointy ^ caret) in SVG and PDF, and preserves it in DXF/DWG', async () => {
    // Exact detail-plate-en.dxf K8 case: right semicircle R=35, arc length 109.96
    const doc = makeArcDimDoc(0, 180, 'mm');

    // 1. SVG uses a true circular arc command `A rx ry 0 0 1 x1 y1`, never a pointy quadratic `Q`
    const svg = exportDocumentToSvg(doc);
    expect(svg).toContain('aria-label="⌒109.96"');
    const arcGlyph = svg.match(/<path d="([^"]+)"[^>]*data-glyph="arc-length"\/>/);
    expect(arcGlyph).not.toBeNull();
    expect(arcGlyph![1]).toMatch(/^M [-\d.]+ [-\d.]+ A [\d.]+ [\d.]+ 0 0 1 [-\d.]+ [-\d.]+$/);

    // 2. PDF uses a smooth circular semicircle (at least 10 segments, NOT a 4-segment pointy chevron ^)
    const pdf = new TextDecoder().decode(exportDocumentToPdf(doc, { ...doc.layouts[0], showTitleBlock: false }));
    const symLine = pdf.split('\n').find((l) => l.includes('/ActualText <FEFF2312>'));
    expect(symLine).toBeDefined();
    const lCount = (symLine!.match(/ l /g) ?? []).length;
    expect(lCount).toBeGreaterThanOrEqual(10);

    // 3. DXF & DWG round-trip keep the unbroken dimension arc (1 arc piece) and the label clear of it
    const dxf = parseDxf(writeDxf(doc));
    const dimArcs = dxf.entities.filter((e) => e.type === 'arc' && Math.abs(e.radius - 41) < 1e-3);
    expect(dimArcs).toHaveLength(1);
    const dxfText = dxf.entities.find((e) => e.type === 'text' && e.text === '⌒109.96');
    expect(dxfText).toBeDefined();
    expect(dxfText!.type === 'text' && dxfText.position.x).toBeGreaterThan(180 + 41 + 4);

    const dwg = (await parseDwg(serializeDrawingDwg(doc).bytes)).doc;
    expect(dwg.entities.some((e) => e.type === 'text' && e.text === '⌒109.96')).toBe(true);
  });

  it('keeps DIMARC text clear in inches, with dimScale=2, and with long/short overrides', () => {
    for (const [units, sc, ov] of [
      ['in', 1, undefined],
      ['mm', 2, 'LONG ARC NOTE <>'],
      ['mm', 1, 'S'],
    ] as const) {
      const doc = makeArcDimDoc(0, 180, units, sc, ov);
      const dim = doc.entities[1] as DimensionEntity;
      const g = computeDimensionGeometry(dim, doc);
      const ds = resolveDimStyle(dim, doc);
      const th = ds.textHeight * sc;
      const halfW = estimateTextWidth(g.label, th) / 2;
      expect(g.textPoint.x - halfW).toBeGreaterThan(g.arc!.center.x + g.arc!.radius + th * 0.15);
    }
  });
});
