import { describe, expect, it } from 'vitest';
import {
  cubicPoint,
  DEFAULT_CURVE_TOLERANCE_MM,
  importPdfToCadDocument,
  PT_TO_MM,
  subdivideCubicAdaptive,
} from './pdfImporter';

const MM_TO_PT = 1 / PT_TO_MM;
const KAPPA = (4 * (Math.SQRT2 - 1)) / 3;
const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

function buildPdf(bodies: Array<string | { dict: string; stream: Uint8Array }>): Uint8Array {
  const chunks: Uint8Array[] = [ascii('%PDF-1.6\n')];
  bodies.forEach((body, i) => {
    if (typeof body === 'string') {
      chunks.push(ascii(`${i + 1} 0 obj\n${body}\nendobj\n`));
    } else {
      chunks.push(ascii(`${i + 1} 0 obj\n<< ${body.dict} /Length ${body.stream.length} >>\nstream\n`));
      chunks.push(body.stream, ascii('\nendstream\nendobj\n'));
    }
  });
  chunks.push(ascii('trailer\n<< /Root 1 0 R >>\n%%EOF\n'));
  const out = new Uint8Array(chunks.reduce((a, c) => a + c.length, 0));
  let pos = 0;
  for (const c of chunks) {
    out.set(c, pos);
    pos += c.length;
  }
  return out;
}

function pointToSegmentDist(p: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

describe('pdfImporter — laser-grade curve fidelity, OCG layers & clean geometry', () => {
  it('subdivides non-circular cubic curves adaptively to <= 0.05 mm max chord error', () => {
    const p0 = { x: 0, y: 0 };
    const p1 = { x: 40, y: 120 };
    const p2 = { x: 120, y: -80 };
    const p3 = { x: 160, y: 40 };

    const pts = [p0, ...subdivideCubicAdaptive(p0, p1, p2, p3, DEFAULT_CURVE_TOLERANCE_MM)];
    expect(pts.length).toBeGreaterThan(12);
    expect(pts.length).toBeLessThanOrEqual(129);

    // Measure worst-case distance from 500 analytical curve points to the adaptive polyline
    let maxErr = 0;
    for (let i = 0; i <= 500; i++) {
      const exact = cubicPoint(p0, p1, p2, p3, i / 500);
      let best = Infinity;
      for (let j = 0; j + 1 < pts.length; j++) {
        const d = pointToSegmentDist(exact, pts[j], pts[j + 1]);
        if (d < best) best = d;
      }
      if (best > maxErr) maxErr = best;
    }
    expect(maxErr).toBeLessThanOrEqual(0.05);
  });

  it('rejects non-circular ellipses from circle recognition so elliptical shapes stay exact splines', async () => {
    // 2:1 ellipse (rx = 40 mm, ry = 20 mm) built from 4 cubics
    const cx = 60 * MM_TO_PT;
    const cy = 40 * MM_TO_PT;
    const rx = 40 * MM_TO_PT;
    const ry = 20 * MM_TO_PT;
    const kx = rx * KAPPA;
    const ky = ry * KAPPA;
    const f = (n: number) => n.toFixed(4);
    const stream = [
      '0 0 0 RG',
      `${f(cx + rx)} ${f(cy)} m`,
      `${f(cx + rx)} ${f(cy + ky)} ${f(cx + kx)} ${f(cy + ry)} ${f(cx)} ${f(cy + ry)} c`,
      `${f(cx - kx)} ${f(cy + ry)} ${f(cx - rx)} ${f(cy + ky)} ${f(cx - rx)} ${f(cy)} c`,
      `${f(cx - rx)} ${f(cy - ky)} ${f(cx - kx)} ${f(cy - ry)} ${f(cx)} ${f(cy - ry)} c`,
      `${f(cx + kx)} ${f(cy - ry)} ${f(cx + rx)} ${f(cy - ky)} ${f(cx + rx)} ${f(cy)} c`,
      'h S',
    ].join('\n');

    const pdf = buildPdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 400 300] >>',
      '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
      { dict: '', stream: ascii(stream) },
    ]);

    const res = await importPdfToCadDocument(pdf, 'ellipse.pdf');
    expect(res.doc.entities).toHaveLength(1);
    expect(res.doc.entities[0].type).toBe('spline');
    expect(res.doc.entities[0].layer).toBe('PDF_Geometry');
  });

  it('preserves PDF OCG layers and respects /CropBox + Form XObject /OC inheritance', async () => {
    // CropBox shifts origin by (+72, +72) pt = (+25.4, +25.4) mm
    const pageStream = [
      '/OC /L0 BDC',
      '1 0 0 RG 72 72 m 144 72 l S',
      'EMC',
      '/Fm0 Do',
    ].join('\n');
    const formStream = '0 0 1 RG 72 100 m 144 100 l S';

    const pdf = buildPdf([
      '<< /Type /Catalog /Pages 2 0 R /OCProperties << /OCGs [6 0 R 7 0 R] >> >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 600 600] /CropBox [72 72 372 372] >>',
      '<< /Type /Page /Parent 2 0 R /Resources << /Properties << /L0 6 0 R >> /XObject << /Fm0 5 0 R >> >> /Contents 4 0 R >>',
      { dict: '', stream: ascii(pageStream) },
      { dict: '/Type /XObject /Subtype /Form /BBox [0 0 300 300] /OC 7 0 R', stream: ascii(formStream) },
      '<< /Type /OCG /Name (Perimeter) >>',
      '<< /Type /OCG /Name (Score) >>',
    ]);

    const res = await importPdfToCadDocument(pdf, 'layers.pdf');
    expect(res.layers).toEqual(expect.arrayContaining(['Perimeter', 'Score']));
    const perim = res.doc.entities.find((e) => e.layer === 'Perimeter');
    const score = res.doc.entities.find((e) => e.layer === 'Score');
    expect(perim?.type).toBe('line');
    expect(score?.type).toBe('line');
    if (perim?.type === 'line') {
      // (72, 72) pt normalized against CropBox (72, 72) => (0, 0) mm; length 72 pt = 25.4 mm
      expect(perim.p1.x).toBeCloseTo(0, 3);
      expect(perim.p1.y).toBeCloseTo(0, 3);
      expect(perim.p2.x).toBeCloseTo(25.4, 3);
    }
  });
});
