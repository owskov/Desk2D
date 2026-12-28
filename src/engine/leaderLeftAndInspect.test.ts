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

describe('Commit C: Left-pointing LEADER/MLEADER & DIMINSPECT PDF dividers', () => {
  it.each([
    { label: 'long mm', pts: [{ x: 28, y: 42 }, { x: -45, y: 42 }], text: 'TOPKANT R420 LANG NOTE', units: 'mm' as const },
    { label: 'short mm multi-segment', pts: [{ x: 28, y: 42 }, { x: 0, y: 60 }, { x: -45, y: 60 }], text: 'H1', units: 'mm' as const },
    { label: 'inches', pts: [{ x: 2, y: 1.5 }, { x: -1, y: 1.5 }], text: 'HOLE 1 LEFT', units: 'in' as const },
  ])('keeps left-pointing leader text strictly to the left of the landing point across BBox, SVG, PDF, DXF, and DWG ($label)', async ({ pts, text, units }) => {
    const doc = makeLeaderDoc(pts, text, units);
    const leader = doc.entities[0] as LeaderEntity;
    const landing = pts[pts.length - 1];
    const gap = leader.textHeight * 0.4;

    // 1. BBox & box-selection extend to the LEFT of landing
    const bb = entityBBox(leader, doc);
    expect(bb.minX).toBeLessThan(landing.x - gap - leader.textHeight * 0.5);
    expect(entityMatchesBox(leader, {
      minX: landing.x - gap - leader.textHeight,
      minY: landing.y - leader.textHeight,
      maxX: landing.x - gap * 0.5,
      maxY: landing.y + leader.textHeight,
    }, true, doc)).toBe(true);

    // 2. SVG: right-aligned (`text-anchor="end"`) strictly left of landing
    const svg = exportDocumentToSvg(doc);
    const svgMatch = svg.match(/<text x="([-\d.]+)" y="([-\d.]+)"[^>]*text-anchor="end"[^>]*>/);
    expect(svgMatch).not.toBeNull();
    expect(Number(svgMatch![1])).toBeCloseTo(landing.x - gap, 3);

    // 3. PDF: text end X in PDF points must sit strictly to the left of the leader landing X
    const pdf = new TextDecoder().decode(exportDocumentToPdf(doc, { ...doc.layouts[0], showTitleBlock: false }));
    const tmMatch = pdf.match(/BT \/F1 ([\d.]+) Tf 1 0 0 1 ([-\d.]+) ([-\d.]+) Tm \(([^)]+)\) Tj ET/);
    expect(tmMatch).not.toBeNull();
    const fontPt = Number(tmMatch![1]);
    const textStartX = Number(tmMatch![2]);
    const textEndX = textStartX + measurePdfTextEm(text) * fontPt;
    // Find the leader landing stroke endpoint in PDF points (the rightmost/leftmost x of the leader path)
    const strokeMatch = pdf.match(/^([-\d.]+) ([-\d.]+) m .*?([-\d.]+) ([-\d.]+) l S$/m);
    expect(strokeMatch).not.toBeNull();
    const landingPdfX = Number(strokeMatch![3]);
    expect(textEndX).toBeLessThan(landingPdfX - 0.1);

    // 4. DXF round-trip: exported TEXT is right-aligned strictly left of landing
    const dxfDoc = parseDxf(writeDxf(doc));
    const dxfText = dxfDoc.entities.find((e) => e.type === 'text' && e.text === text);
    expect(dxfText).toBeDefined();
    expect(dxfText!.type === 'text' && dxfText.align).toBe('right');
    expect(dxfText!.type === 'text' && dxfText.position.x).toBeCloseTo(landing.x - gap, 3);

    // 5. DWG R2000 (via explodeEntity) & AC1004 round-trip
    const exploded = explodeEntity(leader, doc)!;
    const expText = exploded.find((e) => e.type === 'text');
    expect(expText && expText.type === 'text' && expText.align).toBe('right');
    expect(expText && expText.type === 'text' && expText.position.x).toBeCloseTo(landing.x - gap, 3);

    const dwgR2000 = (await parseDwg(serializeDrawingDwg(doc).bytes)).doc;
    const r2000Text = dwgR2000.entities.find((e) => e.type === 'text' && e.text === text);
    expect(r2000Text && r2000Text.type === 'text' && r2000Text.align).toBe('right');
    expect(r2000Text && r2000Text.type === 'text' && r2000Text.position.x).toBeCloseTo(landing.x - gap, 2);

    const dwgAc1004 = (await parseDwg(writeDwg(doc))).doc;
    const acText = dwgAc1004.entities.find((e) => e.type === 'text' && e.text === text);
    expect(acText && acText.type === 'text' && acText.align).toBe('right');
    expect(acText && acText.type === 'text' && acText.position.x).toBeCloseTo(landing.x - gap, 2);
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
