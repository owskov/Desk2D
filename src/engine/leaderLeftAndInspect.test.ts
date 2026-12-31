import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  entityBBox,
  entityMatchesBox,
  explodeEntity,
  makeBaseProps,
  type CadDocument,
  type DimensionEntity,
  type LeaderEntity,
} from '@core/index';
import { exportDocumentToPdf } from '@export/pdfExporter';
import { measurePdfTextEm } from '@export/multiPagePdf';
import { exportDocumentToSvg } from '@export/svgExporter';
import { writeDxf } from '@dxf/writer';
import { parseDxf } from '@dxf/parser';
import { writeDwg } from '@dwg/writer';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { parseDwg } from '@dwg/reader';

function makeLeaderDoc(points: Array<{ x: number; y: number }>, text: string, units: 'mm' | 'in' = 'mm'): CadDocument {
  const doc = createBlankDocument();
  doc.settings.units = units;
  const h = units === 'in' ? 0.125 : 2.5;
  const leader: LeaderEntity = {
    ...makeBaseProps(doc),
    type: 'leader',
    points,
    text,
    textHeight: h,
    arrowSize: h,
  };
  doc.entities.push(leader);
  return doc;
}

describe('LEADER/MLEADER text placement and DIMINSPECT PDF dividers', () => {
  it.each([
    { label: 'long mm', pts: [{ x: 28, y: 42 }, { x: -45, y: 42 }], text: 'TOPKANT R420 LANG NOTE', units: 'mm' as const },
    { label: 'short mm multi-segment', pts: [{ x: 28, y: 42 }, { x: 0, y: 60 }, { x: -45, y: 60 }], text: 'H1', units: 'mm' as const },
    { label: 'inches', pts: [{ x: 2, y: 1.5 }, { x: -1, y: 1.5 }], text: 'HOLE 1 LEFT', units: 'in' as const },
  ])('starts left-pointing leader text to the right of the landing point across BBox, SVG, PDF, DXF, and DWG ($label)', async ({ pts, text, units }) => {
    const doc = makeLeaderDoc(pts, text, units);
    const leader = doc.entities[0] as LeaderEntity;
    const landing = pts[pts.length - 1];
    const gap = leader.textHeight * 0.4;

    // Probe below the horizontal segment so only the text can intersect the box.
    const bb = entityBBox(leader, doc);
    expect(bb.minX).toBeCloseTo(landing.x, 6);
    const textBox = {
      minX: landing.x + gap,
      minY: landing.y - leader.textHeight * 0.4,
      maxX: landing.x + gap + leader.textHeight,
      maxY: landing.y - leader.textHeight * 0.2,
    };
    expect(entityMatchesBox(leader, textBox, true, doc)).toBe(true);
    expect(entityMatchesBox(leader, {
      ...textBox,
      minX: landing.x - gap - leader.textHeight,
      maxX: landing.x - gap,
    }, true, doc)).toBe(false);

    const svg = exportDocumentToSvg(doc);
    expect(svg).not.toContain('text-anchor="end"');
    const svgMatch = svg.match(/<text x="([-\d.]+)" y="([-\d.]+)"[^>]*>/);
    expect(svgMatch).not.toBeNull();
    expect(Number(svgMatch![1])).toBeCloseTo(landing.x + gap, 3);

    const pdf = new TextDecoder().decode(exportDocumentToPdf(doc, { ...doc.layouts[0], showTitleBlock: false }));
    const tmMatch = pdf.match(/BT \/F1 ([\d.]+) Tf 1 0 0 1 ([-\d.]+) ([-\d.]+) Tm \(([^)]+)\) Tj ET/);
    expect(tmMatch).not.toBeNull();
    const textStartX = Number(tmMatch![2]);
    const strokeMatch = pdf.match(/^([-\d.]+) ([-\d.]+) m .*?([-\d.]+) ([-\d.]+) l S$/m);
    expect(strokeMatch).not.toBeNull();
    const landingPdfX = Number(strokeMatch![3]);
    expect(textStartX).toBeGreaterThan(landingPdfX + 0.1);

    const dxfDoc = parseDxf(writeDxf(doc));
    const dxfText = dxfDoc.entities.find((e) => e.type === 'text' && e.text === text);
    expect(dxfText).toBeDefined();
    expect(dxfText!.type === 'text' && dxfText.align).toBe('left');
    expect(dxfText!.type === 'text' && dxfText.position.x).toBeCloseTo(landing.x + gap, 3);

    // DWG R2000 (via explodeEntity) and AC1004 round-trip
    const exploded = explodeEntity(leader, doc)!;
    const expText = exploded.find((e) => e.type === 'text');
    expect(expText && expText.type === 'text' && expText.align).toBe('left');
    expect(expText && expText.type === 'text' && expText.position.x).toBeCloseTo(landing.x + gap, 3);

    const dwgR2000 = (await parseDwg(serializeDrawingDwg(doc).bytes)).doc;
    const r2000Text = dwgR2000.entities.find((e) => e.type === 'text' && e.text === text);
    expect(r2000Text && r2000Text.type === 'text' && r2000Text.align).toBe('left');
    expect(r2000Text && r2000Text.type === 'text' && r2000Text.position.x).toBeCloseTo(landing.x + gap, 2);

    const dwgAc1004 = (await parseDwg(writeDwg(doc))).doc;
    const acText = dwgAc1004.entities.find((e) => e.type === 'text' && e.text === text);
    expect(acText && acText.type === 'text' && acText.align).toBe('left');
    expect(acText && acText.type === 'text' && acText.position.x).toBeCloseTo(landing.x + gap, 2);
  });

  it('keeps right-pointing leaders unchanged (left-aligned to the right of landing)', () => {
    const doc = makeLeaderDoc([{ x: 100, y: 42 }, { x: 160, y: 42 }], 'RIGHT NOTE', 'mm');
    const svg = exportDocumentToSvg(doc);
    expect(svg).not.toContain('text-anchor="end"');
    const dxfDoc = parseDxf(writeDxf(doc));
    const dxfText = dxfDoc.entities.find((e) => e.type === 'text' && e.text === 'RIGHT NOTE');
    expect(dxfText && dxfText.type === 'text' && dxfText.align).toBe('left');
    expect(dxfText && dxfText.type === 'text' && dxfText.position.x).toBeCloseTo(161, 3);
  });

  it.each([
    { label: 'MMM', value: '180.00', rate: '100%', shape: 'angular' as const },
    { label: 'INSP', value: '180.00', rate: '100%', shape: 'round' as const },
    { label: 'W', value: '88.88', rate: '100%', shape: 'angular' as const },
  ])('keeps DIMINSPECT PDF dividers strictly clear of wide/short label, value, and rate ($label | $value | $rate)', ({ label, rate, shape }) => {
    const doc = createBlankDocument();
    const dim: DimensionEntity = {
      ...makeBaseProps(doc),
      type: 'dimension',
      dimType: 'linear',
      p1: { x: 0, y: 0 },
      p2: { x: 180, y: 0 },
      textPos: { x: 90, y: -25 },
      inspection: { shape, label, rate },
    };
    doc.entities.push(dim);
    const pdf = new TextDecoder().decode(exportDocumentToPdf(doc, { ...doc.layouts[0], showTitleBlock: false }));

    const textOps = [...pdf.matchAll(/BT \/F1 ([\d.]+) Tf 1 0 0 1 ([-\d.]+) ([-\d.]+) Tm \(([^)]+)\) Tj ET/g)].map((m) => ({
      fontPt: Number(m[1]),
      x: Number(m[2]),
      y: Number(m[3]),
      text: m[4],
      w: measurePdfTextEm(m[4]) * Number(m[1]),
    }));
    const tLabel = textOps.find((t) => t.text === label)!;
    const tVal = textOps.find((t) => t.text === '180.00')!;
    const tRate = textOps.find((t) => t.text === rate)!;
    expect(tLabel).toBeDefined();
    expect(tVal).toBeDefined();
    expect(tRate).toBeDefined();

    // Vertical divider lines have identical x1 === x2 and span the inspection box height around tVal.y
    const verticals = [...pdf.matchAll(/^([-\d.]+) ([-\d.]+) m ([-\d.]+) ([-\d.]+) l S$/gm)]
      .map((m) => ({ x1: Number(m[1]), y1: Number(m[2]), x2: Number(m[3]), y2: Number(m[4]) }))
      .filter((l) => Math.abs(l.x1 - l.x2) < 1e-3 && Math.min(l.y1, l.y2) < tVal.y && Math.max(l.y1, l.y2) > tVal.y && l.x1 > tLabel.x && l.x1 < tRate.x + tRate.w)
      .sort((a, b) => a.x1 - b.x1);
    expect(verticals).toHaveLength(2);
    const [leftDiv, rightDiv] = verticals;
    const minMarginPt = tVal.fontPt * 0.2;
    expect(tLabel.x + tLabel.w + minMarginPt).toBeLessThanOrEqual(leftDiv.x1);
    expect(leftDiv.x1 + minMarginPt).toBeLessThanOrEqual(tVal.x);
    expect(tVal.x + tVal.w + minMarginPt).toBeLessThanOrEqual(rightDiv.x1);
    expect(rightDiv.x1 + minMarginPt).toBeLessThanOrEqual(tRate.x);
  });
});
