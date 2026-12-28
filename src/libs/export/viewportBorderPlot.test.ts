/**
 * skitsemaal-eksport-01 (#283): »Print border« per viewport. The frame around a viewport is left out of the PDF when
 * Print border is off or when the frame sits on a layer that does not print (such as DEFPOINTS). What the viewport
 * shows always prints. The plot preview shows the same as the PDF, and on the sheet the frame can still be seen.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, type CadDocument, type CadEntity, type LayoutConfig, type PaperViewport } from '../core/types';
import { createViewportFromRect, viewportFileLayer, viewportPrintsBorder, withViewportBorderLayer } from '../core/paperSheet';
import { exportDocumentToPdf } from './pdfExporter';
import { deserializeProject, serializeProject } from './projectIO';
import { writeDxf } from '../dxf/writer';
import { parseDxf } from '../dxf/parser';
import { renderPaperSpaceLayout, renderPlotPreview } from '../renderer/canvasRenderer';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER' as const, lineweight: -1, ltscale: 1, visible: true };
/** The PDF's viewport frame: grey 0.35 pt stroke, then a rectangle. */
const FRAME = /0\.55 0\.58 0\.62 RG \[\] 0 d 0\.35 w\s+[-\d.]+ [-\d.]+ [-\d.]+ [-\d.]+ re S/g;

function sheetDoc(vp: Partial<PaperViewport> = {}): { doc: CadDocument; layout: LayoutConfig } {
  const doc = createBlankDocument('Plate');
  doc.entities = [
    { ...base, id: 'r', type: 'polyline', closed: true, vertices: [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 60 }, { x: 0, y: 60 }] } as CadEntity,
  ];
  const viewport: PaperViewport = { id: 'vp1', x: 20, y: 20, width: 200, height: 120, camera: { x: 60, y: 30, zoom: 1 }, scale: 1, locked: false, frozenLayers: [], ...vp };
  const layout: LayoutConfig = { ...doc.layouts[0], paperSize: 'A4', orientation: 'landscape', scale: 0, showTitleBlock: false, viewports: [viewport] };
  doc.layouts = [layout];
  doc.activeSpace = layout.id;
  return { doc, layout };
}

const pdf = (doc: CadDocument, layout: LayoutConfig) => new TextDecoder('latin1').decode(exportDocumentToPdf(doc, layout));
const frames = (raw: string) => (raw.match(FRAME) ?? []).length;
/** The model's 120 × 60 outline printed inside the viewport (a path of four lines). */
const contentPrinted = (raw: string) => /[-\d.]+ [-\d.]+ m(\s+[-\d.]+ [-\d.]+ l){3}/.test(raw);

/** A canvas that records each strokeRect with its colour and dash, and ignores everything else. */
function recorder(): { ctx: CanvasRenderingContext2D; rects: Array<{ color: string; dashed: boolean }>; texts: string[] } {
  const rects: Array<{ color: string; dashed: boolean }> = [];
  const texts: string[] = [];
  const state: Record<string, unknown> = { strokeStyle: '#000', lineWidth: 1 };
  let dash: number[] = [];
  const stack: Array<{ s: Record<string, unknown>; d: number[] }> = [];
  const noop = () => {};
  const special: Record<string, unknown> = {
    canvas: { width: 1200, height: 900 },
    save: () => stack.push({ s: { ...state }, d: [...dash] }),
    restore: () => { const t = stack.pop(); if (t) { Object.assign(state, t.s); dash = t.d; } },
    setLineDash: (d: number[]) => { dash = [...d]; },
    getLineDash: () => [...dash],
    strokeRect: () => rects.push({ color: String(state.strokeStyle).toLowerCase(), dashed: dash.length > 0 }),
    fillText: (t: string) => texts.push(String(t)),
    measureText: (t: string) => ({ width: String(t).length * 5, actualBoundingBoxAscent: 7, actualBoundingBoxDescent: 2 }),
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    createPattern: () => null,
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    isPointInPath: () => false,
  };
  const ctx = new Proxy(state, {
    get: (s, k: string) => (k in special ? special[k] : k in s ? s[k] : noop),
    set: (s, k: string, v) => { s[k] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, rects, texts };
}

const FRAME_GREY = '#8c949e';

/** Group 8 (layer) of each VIEWPORT entity in a DXF text. */
function viewportLayers(dxf: string): string[] {
  const l = dxf.split(/\r?\n/).map((s) => s.trim());
  const out: string[] = [];
  for (let i = 1; i < l.length; i += 2) {
    if (l[i - 1] !== '0' || l[i] !== 'VIEWPORT') continue;
    for (let j = i + 1; j + 1 < l.length && l[j] !== '0'; j += 2) if (l[j] === '8') { out.push(l[j + 1]); break; }
  }
  return out;
}

describe('skitsemaal-eksport-01 · Print border per viewport', () => {
  it('old sheets keep the frame on paper (no field, layer 0)', () => {
    const { doc, layout } = sheetDoc();
    const raw = pdf(doc, layout);
    expect(frames(raw)).toBe(1);
    expect(contentPrinted(raw)).toBe(true);
  });

  it('Print border off: no frame in the PDF, the content still prints', () => {
    const { doc, layout } = sheetDoc({ plotBorder: false });
    const raw = pdf(doc, layout);
    expect(frames(raw)).toBe(0);
    expect(contentPrinted(raw)).toBe(true);
  });

  it('a frame on DEFPOINTS or on a layer that does not print stays off paper, even with Print border on', () => {
    const def = sheetDoc({ layer: 'Defpoints', plotBorder: true });
    expect(frames(pdf(def.doc, def.layout))).toBe(0);
    expect(contentPrinted(pdf(def.doc, def.layout))).toBe(true);
    const own = sheetDoc({ layer: 'VPORTS' });
    own.doc.layers = [...own.doc.layers, { name: 'VPORTS', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: false }];
    expect(viewportPrintsBorder(own.doc, own.layout.viewports![0])).toBe(false);
    expect(frames(pdf(own.doc, own.layout))).toBe(0);
    const printing = sheetDoc({ layer: 'VPORTS' });
    printing.doc.layers = [...printing.doc.layers, { name: 'VPORTS', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true }];
    expect(frames(pdf(printing.doc, printing.layout))).toBe(1);
  });

  it('new viewports made in Desk2D start with Print border off', () => {
    const { doc } = sheetDoc();
    expect(createViewportFromRect({ x: 0, y: 0, width: 50, height: 40 }, doc, 1).plotBorder).toBe(false);
  });

  it('the plot preview shows the same as the PDF: frame only when it prints, no viewport label', () => {
    for (const [vp, expected] of [[{}, 1], [{ plotBorder: false }, 0], [{ layer: 'DEFPOINTS' }, 0]] as const) {
      const { doc, layout } = sheetDoc(vp);
      const rec = recorder();
      renderPlotPreview(rec.ctx, 1200, 900, doc, layout);
      expect(rec.rects.filter((r) => r.color === FRAME_GREY).length).toBe(expected);
      expect(rec.texts.some((t) => /^(?:VP|Viewport) /.test(t))).toBe(false);
      expect(frames(pdf(doc, layout))).toBe(expected);
    }
  });

  it('on the sheet the frame still shows so the viewport can be picked: solid when it prints, dashed when not', () => {
    const on = recorder();
    const a = sheetDoc();
    const view = { panX: 0, panY: 0, zoom: 1 };
    renderPaperSpaceLayout(on.ctx, 1200, 900, a.doc, a.layout, view);
    const off = recorder();
    const b = sheetDoc({ plotBorder: false });
    renderPaperSpaceLayout(off.ctx, 1200, 900, b.doc, b.layout, view);
    expect(on.rects.some((r) => r.color === '#64748b' && !r.dashed)).toBe(true);
    expect(off.rects.some((r) => r.color === '#a3adbb' && r.dashed)).toBe(true);
    expect(off.texts).toContain('Viewport 1 · 1:1');
  });

  it('save and open keep the choice', () => {
    const { doc } = sheetDoc({ plotBorder: false });
    const back = deserializeProject(serializeProject(doc));
    expect(back.layouts[0].viewports![0].plotBorder).toBe(false);
    const copy = structuredClone(back.layouts[0]);
    expect(copy.viewports![0].plotBorder).toBe(false);
  });

  it('DXF: a frame that does not print is written on DEFPOINTS and the choice comes back', () => {
    const { doc } = sheetDoc({ plotBorder: false });
    expect(viewportFileLayer(doc, doc.layouts[0].viewports![0])).toBe('DEFPOINTS');
    expect(withViewportBorderLayer(doc).layers.some((l) => l.name === 'DEFPOINTS' && l.printable === false)).toBe(true);
    const dxf = writeDxf(doc);
    // The sheet's own overall viewport stays on 0; the viewport the user placed goes on DEFPOINTS.
    expect(viewportLayers(dxf)).toEqual(['0', 'DEFPOINTS']);
    const back = parseDxf(dxf);
    const vp = back.layouts[0].viewports![0];
    expect(vp.plotBorder).toBe(false);
    expect(frames(pdf(back, back.layouts[0]))).toBe(0);
    // An old sheet with the frame on: layer 0 in the file, frame back on paper.
    const old = sheetDoc();
    const oldDxf = writeDxf(old.doc);
    expect(viewportLayers(oldDxf)).toEqual(['0', '0']);
    const oldBack = parseDxf(oldDxf);
    expect(frames(pdf(oldBack, oldBack.layouts[0]))).toBe(1);
  });

  it('a received DXF keeps the frame unless its layer does not print', () => {
    // Strip Desk2D's own layout data so only the native VIEWPORT (layer DEFPOINTS) is read, as from another program.
    const { doc } = sheetDoc({ plotBorder: false });
    const full = writeDxf(doc);
    const foreign = full.replace(/^\s*999\r?\nDESK2D_LAYOUTS_B64:[^\r\n]*\r?\n/m, '');
    expect(foreign.length).toBeLessThan(full.length);
    const back = parseDxf(foreign);
    const vp = back.layouts[0]?.viewports?.[0];
    expect(vp?.layer?.toUpperCase()).toBe('DEFPOINTS');
    expect(vp?.plotBorder).toBeUndefined();
    expect(frames(pdf(back, back.layouts[0]))).toBe(0);
  });
});
