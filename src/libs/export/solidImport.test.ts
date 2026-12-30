import { cutOutlines, hasUnstrokedFills } from './cutOutlines';
import { expect, it } from 'vitest';
import { prepareAiForLaser } from '../laser/aiToLaser';
import { cleanDocumentForLaser, getDefaultLaserProfile } from '../laser/laserCleanup';
import { pointInPolygon, polygonArea } from '@geom/index';
import { createBlankDocument, makeBaseProps, type CadDocument } from '@core/index';
import { writeDxf } from '@dxf/writer';
import { parseDxf } from '@dxf/parser';
import { writeDwgR2000 } from '@dwg/r2000Writer';
import { parseDwg } from '@dwg/reader';
import { serializeProject, deserializeProject } from './projectIO';
import { exportDocumentToPdf } from './pdfExporter';
import { exportDocumentToSvg } from './svgExporter';
import { importPdfToCadDocument as pdf } from './pdfImporter';
import { importSvgToCadDocument as svg } from './svgImporter';

const wrap = (s: string) => '<svg width="200mm" height="100mm" viewBox="0 0 200 100">' + s + '</svg>';
const plate = 'M0 0H100V50H0Z M10 10H40V40H10Z M20 20H30V30H20Z';
const fills = (d: CadDocument) => d.entities.filter(e => e.type === 'hatch');
const pdfFile = (stream: string, twice = false) => new TextEncoder().encode([
  '%PDF-1.6',
  '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
  '2 0 obj << /Type /Pages /Kids [3 0 R' + (twice ? ' 6 0 R' : '') + '] /Count ' + (twice ? 2 : 1) + ' /MediaBox [0 0 300 200] >> endobj',
  '3 0 obj << /Type /Page /Parent 2 0 R /Resources << /ExtGState << /A << /ca 0.4 >> >> >> /Contents 4 0 R >> endobj',
  '4 0 obj << /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream\nendobj',
  '5 0 obj << /Type /XObject /Subtype /Form /BBox [0 0 200 100] /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream\nendobj',
  '6 0 obj << /Type /Page /Parent 2 0 R /Rotate 90 /Resources << /XObject << /F 5 0 R >> >> /Contents 7 0 R >> endobj',
  '7 0 obj << /Length 5 >>\nstream\n/F Do\nendstream\nendobj',
  'trailer << /Root 1 0 R >>\n%%EOF',
].join('\n'));

it('SVG inherits independent paints through use and transforms, including islands', () => {
  const { doc, sizeMm } = svg(wrap('<defs><path id="part" d="' + plate + '"/></defs>' +
    '<g id="Parts" fill="#2277aa" fill-opacity="50%" opacity=".8" fill-rule="evenodd" transform="translate(5 0) scale(2)"><use href="#part" stroke="#ee1100"/></g>'));
  expect(sizeMm).toEqual({ width: 200, height: 100 });
  expect(doc.entities.map(e => e.type)).toEqual(['hatch', 'polyline', 'polyline', 'polyline']);
  expect(fills(doc)[0]).toMatchObject({ pattern: 'SOLID', layer: 'Parts', color: '#2277aa', solidOpacity: 0.4 });
  expect(fills(doc)[0].loops).toHaveLength(3);
  expect(doc.entities[1].color).toBe('#ee1100');
  expect(fills(svg(wrap('<path d="' + plate + '"/>')).doc)[0].loops).toHaveLength(1);
  expect(fills(svg(wrap('<path d="M0 0H100V50H0Z M10 10V40H40V10Z"/>')).doc)[0].loops).toHaveLength(2);
});

it('clips SVG fill, skips white page and reports unsupported paint without imaginary strokes', () => {
  const result = svg(wrap('<rect fill="white" width="200" height="100"/><defs><clipPath id="window"><rect width="30" height="40"/></clipPath></defs>' +
    '<g clip-path="url(#window)"><rect width="50" height="60" fill="red"/></g><circle r="4" fill="url(#grad)"/>'));
  expect(result.doc.entities.map(e => e.type)).toEqual(['hatch']);
  expect(result.sizeMm).toEqual({ width: 30, height: 40 });
  expect(result.skipped).toMatchObject({ gradients: 1, backgrounds: 1 });
});

it('PDF compound paints, alpha, rotated Form page and separate strokes', async () => {
  const path = '0 0 100 50 re 10 10 30 30 re 20 20 10 10 re ';
  const { doc, pageCount } = await pdf(pdfFile('/A gs 1 0 0 rg 0 0 1 RG ' + path + 'B*', true));
  expect(pageCount).toBe(2);
  expect(fills(doc)).toHaveLength(2);
  expect(fills(doc)[0]).toMatchObject({ pattern: 'SOLID', color: '#ff0000', solidOpacity: 0.4 });
  expect(fills(doc).map(e => e.loops.length)).toEqual([3, 3]);
  expect(doc.entities.filter(e => e.type === 'polyline')).toHaveLength(6);
  for (const [op, n] of [['f', 1], ['f*', 3]] as const) {
    const d = (await pdf(pdfFile(path + op))).doc;
    expect(d.entities).toHaveLength(1);
    expect(fills(d)[0].loops).toHaveLength(n);
  }
});

it('keeps a filled plate with a hole in editable files and on re-export', async () => {
  const { doc } = svg(wrap('<path fill="#3366aa" fill-rule="evenodd" d="M0 0H200V100H0Z M120 50A20 20 0 1 0 80 50A20 20 0 1 0 120 50Z"/>'));
  expect(doc.entities.map(e => e.type)).toEqual(['hatch']);
  // R2000 stores SOLID triangles. Verify the actual painted region after reopening.
  const dwg = (await parseDwg(writeDwgR2000(doc), 'part.dwg')).doc;
  const triangles = fills(dwg).flatMap(e => e.loops);
  expect(triangles.some(t => pointInPolygon({ x: 100, y: 50 }, t))).toBe(false);
  expect(triangles.reduce((sum, t) => sum + polygonArea(t), 0)).toBeCloseTo(20000 - polygonArea(fills(doc)[0].loops[1]), 4);
  for (const d of [deserializeProject(serializeProject(doc)), parseDxf(writeDxf(doc)),
    svg(exportDocumentToSvg(doc)).doc,
    (await pdf(exportDocumentToPdf(doc, { ...doc.layouts[0], scale: 1, showTitleBlock: false }))).doc]) {
    expect(fills(d).some(e => e.pattern === 'SOLID' && e.loops.length === 2)).toBe(true);
  }
});

it('recovers the adaptively sampled PDF circle but not a slightly oval contour', async () => {
  const doc = createBlankDocument('Plate', 'mm');
  doc.entities = [
    { ...makeBaseProps(doc), type: 'circle', center: { x: 40, y: 30 }, radius: 20 },
    { ...makeBaseProps(doc), type: 'ellipse', center: { x: 90, y: 30 }, rx: 20, ry: 19.99, rotation: 0 },
  ];
  const back = await pdf(exportDocumentToPdf(doc, { ...doc.layouts[0], scale: 1, showTitleBlock: false }));
  const circles = back.doc.entities.filter(e => e.type === 'circle');
  expect(circles).toHaveLength(1);
  expect(circles[0].radius).toBeCloseTo(20, 3);
});

it('keeps legacy circles and rejects regular polygons with an unrelated sample count', async () => {
  const ring = (count: number) => Array.from({ length: count }, (_, i) => {
    const angle = 2 * Math.PI * i / count;
    return `${(100 + 50 * Math.cos(angle)).toFixed(3)} ${(100 + 50 * Math.sin(angle)).toFixed(3)} ${i ? 'l' : 'm'}`;
  }).join(' ') + ' h S';
  const legacy = await pdf(pdfFile(ring(64)));
  expect(legacy.doc.entities[0].type).toBe('circle');
  const polygon = await pdf(pdfFile(ring(96)));
  expect(polygon.doc.entities[0]).toMatchObject({ type: 'polyline', closed: true });
});

it('preserves the sampled contour when PDF circle recognition is disabled', async () => {
  const doc = createBlankDocument('Plate', 'mm');
  doc.entities = [{ ...makeBaseProps(doc), type: 'circle', center: { x: 40, y: 30 }, radius: 20 }];
  const bytes = exportDocumentToPdf(doc, { ...doc.layouts[0], scale: 1, showTitleBlock: false });
  const result = await pdf(bytes, 'plate.pdf', { recognizeArcsAndCircles: false });
  const outline = result.doc.entities.find(e => e.type === 'polyline');
  expect(outline?.closed).toBe(true);
  expect(outline?.vertices).toHaveLength(100);
});

it('adds zero cuts to either laser workflow', async () => {
  for (const doc of [
    svg(wrap('<rect width="100" height="50" fill="#2277aa" stroke="black"/><circle cx="10" cy="10" r="4"/>')).doc,
    (await pdf(pdfFile('0 0 100 50 re B 10 10 4 4 re f'))).doc,
  ]) {
    expect(fills(doc)).toHaveLength(2);
    expect(cleanDocumentForLaser(doc, getDefaultLaserProfile()).kept).toHaveLength(1);
    expect(prepareAiForLaser(doc).cutEntities).toHaveLength(1);
  }
});

it('keeps unmarked small parts, skips identified glyphs and white text masks and counts paint servers', async () => {
  const result = svg(wrap('<rect fill="white" width="50" height="10"/><text x="1" y="6">Plate</text>' +
    '<use href="#glyph2-1"/><rect width="1" height="1" fill="#ffffff"/><rect width="1" height="1" fill="url(#h)"/>'));
  expect(result.skipped).toMatchObject({ backgrounds: 1, glyphs: 1, gradients: 1 });
  expect(result.fillCount).toBe(1);
  const a = await pdf(pdfFile('1 g 0 0 300 200 re f /Pattern cs /P scn 10 10 10 10 re f /S sh'));
  expect(a.fills).toMatchObject({ imported: 0, gradients: 2, backgrounds: 1 });
  expect(a.doc.entities).toEqual([]);
});

it('applies inherited SVG stroke opacity only to strokes, closes open fills only and clips PDF strokes separately', async () => {
  const d = svg(wrap('<g stroke="#112233" stroke-opacity=".6"><path fill="rgba(255,0,0,.4)" d="M5 5H20V20"/></g>')).doc;
  expect(d.entities[0]).toMatchObject({ type: 'hatch', solidOpacity: 0.4, color: '#ff0000' });
  expect(d.entities[0].transparency).toBeUndefined();
  expect(d.entities[1]).toMatchObject({ type: 'polyline', closed: false, transparency: 0.4 });
  const result = await pdf(pdfFile('0 0 20 20 re W n 10 5 30 10 re B'));
  expect(fills(result.doc)).toHaveLength(1);
  expect(result.doc.entities.slice(1).every(e => e.type === 'line' || (e.type === 'polyline' && !e.closed))).toBe(true);
});

it('makes PDF contours from the painted region once, keeping a stroked path single', async () => {
  const shape = '0 0 100 50 re 10 10 30 30 re 20 20 10 10 re ';
  const both = (await pdf(pdfFile(shape + 'B*'))).doc;
  expect(hasUnstrokedFills(both)).toBe(false);
  expect(cutOutlines(both, 'both').entities).toHaveLength(4);
  const filled = (await pdf(pdfFile(shape + 'f*'))).doc;
  expect(hasUnstrokedFills(filled)).toBe(true);
  expect(cutOutlines(filled, 'outlines').entities.filter(e => e.type === 'polyline' && e.closed)).toHaveLength(3);
  const nonzero = (await pdf(pdfFile(shape + 'f'))).doc;
  expect(cutOutlines(nonzero, 'outlines').entities).toHaveLength(1);
});
