import { describe, expect, it } from 'vitest';
import { createBlankDocument, type LayoutConfig, type PaperSizeName } from '@core/index';
import { computePaperSheetTransform, titleBlockTexts } from '@core/paperSheet';
import { HELVETICA_CAP_EM, SEGOE_UI_CAP_EM } from '@core/textMetrics';
import { renderPaperSpaceLayout } from '../renderer/canvasRenderer';
import { exportDocumentToPdf } from './pdfExporter';

// tekst-hoejde-versal-02: Desk2D's title block on the sheet is the one on paper. Each text sits where the PDF prints it,
// and its capitals are as tall as the PDF's (font size × Helvetica's cap height), at every zoom.

const PT_MM = 25.4 / 72;

interface Drawn { text: string; xMm: number; yMm: number; capMm: number }

/** Draw the sheet into a recording canvas and return every fillText in paper mm (y up from the lower edge). */
function drawSheet(W: number, H: number, layout: LayoutConfig): { drawn: Drawn[]; pw: number } {
  const doc = createBlankDocument('Beslag', 'mm');
  const { pxPerMm, sx, sy, ph, pw } = computePaperSheetTransform(W, H, layout);
  let m = [1, 0, 0, 1, 0, 0];
  let state: Record<string, unknown> = { font: '10px sans-serif', fillStyle: '#000', strokeStyle: '#000', textBaseline: 'alphabetic' };
  const stack: Array<{ m: number[]; s: Record<string, unknown> }> = [];
  const drawn: Drawn[] = [];
  const mul = (n: number[]) => {
    m = [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
      m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  };
  // A canvas whose fonts report no usable bounding box: the renderer then sizes by Segoe UI's cap height.
  const ctx: Record<string, unknown> = {
    canvas: { width: W, height: H },
    save: () => stack.push({ m: [...m], s: { ...state } }),
    restore: () => { const t = stack.pop(); if (t) { m = t.m; state = t.s; } },
    setTransform: (a: number, b: number, c: number, d: number, e: number, f: number) => { m = [a, b, c, d, e, f]; },
    resetTransform: () => { m = [1, 0, 0, 1, 0, 0]; },
    getTransform: () => ({ a: m[0], b: m[1], c: m[2], d: m[3], e: m[4], f: m[5] }),
    translate: (x: number, y: number) => mul([1, 0, 0, 1, x, y]),
    rotate: (a: number) => mul([Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0]),
    scale: (x: number, y: number) => mul([x, 0, 0, y, 0, 0]),
    transform: (a: number, b: number, c: number, d: number, e: number, f: number) => mul([a, b, c, d, e, f]),
    fillText: (t: string, x: number, y: number) => {
      const px = parseFloat(/([\d.]+)px/.exec(String(state.font))?.[1] ?? '0');
      const X = m[0] * x + m[2] * y + m[4];
      const Y = m[1] * x + m[3] * y + m[5];
      drawn.push({ text: t, xMm: (X - sx) / pxPerMm, yMm: ph - (Y - sy) / pxPerMm, capMm: (px * SEGOE_UI_CAP_EM * Math.hypot(m[2], m[3])) / pxPerMm });
    },
    measureText: (t: string) => ({ width: t.length * 6, actualBoundingBoxAscent: 0, actualBoundingBoxDescent: 0 }),
    getLineDash: () => [],
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    createPattern: () => null,
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  };
  const proxy = new Proxy(ctx, {
    get: (t, k: string) => (k in t ? t[k] : k in state ? state[k] : () => {}),
    set: (t, k: string, v) => { if (k in t) t[k] = v; else state[k] = v; return true; },
  });
  renderPaperSpaceLayout(proxy as unknown as CanvasRenderingContext2D, W, H, doc, layout);
  return { drawn, pw };
}

const sheet = (paperSize: PaperSizeName, orientation: LayoutConfig['orientation']): LayoutConfig => ({
  id: 'S1', name: 'Sheet', paperSize, orientation, scale: 0, monochrome: false, showTitleBlock: true, title: 'BESLAG A',
  author: 'TEAM 20', drawingNumber: 'TEG-0042', revision: 'B', autoDarkenLightColors: false,
});

describe('FACIT · the title block on the sheet has the PDF’s text heights and places (tekst-hoejde-versal-02)', () => {
  const cases: Array<[PaperSizeName, LayoutConfig['orientation'], number, number]> = [
    ['A3', 'landscape', 1200, 900], ['A4', 'portrait', 1200, 900], ['A1', 'landscape', 800, 600], ['A4', 'portrait', 360, 290],
  ];
  for (const [paper, orient, W, H] of cases) {
    it(`${paper} ${orient} on a ${W}×${H} canvas`, () => {
      const layout = sheet(paper, orient);
      const { drawn, pw } = drawSheet(W, H, layout);
      const doc = createBlankDocument('Beslag', 'mm');
      const want = titleBlockTexts(doc, layout, pw / PT_MM, 'Desk2D - Sheet').filter((t) => t.text);
      // The PDF prints these texts (its title block comes from the same list).
      const pdf = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, layout));
      expect(pdf).toContain('TEG-0042');
      for (const t of want) {
        const got = drawn.find((d) => d.text === t.text);
        expect(got, `${t.text} drawn on the sheet`).toBeDefined();
        const capWant = t.sizePt * HELVETICA_CAP_EM * PT_MM;
        expect(Math.abs(got!.capMm / capWant - 1), `${t.text}: cap ${got!.capMm.toFixed(3)} mm, PDF ${capWant.toFixed(3)} mm`).toBeLessThan(0.01);
        expect(Math.abs(got!.xMm - t.x * PT_MM), `${t.text} x`).toBeLessThan(0.05);
        expect(Math.abs(got!.yMm - t.y * PT_MM), `${t.text} baseline`).toBeLessThan(0.05);
      }
      // The drawing number is 9 pt Helvetica bold in the PDF: 2.28 mm capitals, on screen as on paper.
      expect(drawn.find((d) => d.text === 'TEG-0042')!.capMm).toBeCloseTo(9 * HELVETICA_CAP_EM * PT_MM, 2);
    });
  }
});
