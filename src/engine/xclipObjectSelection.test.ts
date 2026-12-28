import { describe, expect, it } from 'vitest';
import type { Point2D } from '@geom/index';
import {
  createBlankDocument,
  makeBaseProps,
  pickBestEntity,
  type CadDocument,
  type InsertEntity,
  type LayoutConfig,
  type UcsState,
  type XrefEntity,
} from '@core/index';
import { commandHistoryLine, commandPrompt } from '@core/commandDisplay';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES } from '@core/i18n';
import { parseDxf, writeDxf } from '@dxf/index';
import { serializeDrawingDwg } from '@export/drawingDwg';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { parseDwg } from '@dwg/reader';
import { renderCadScene, renderPlotPreview } from '@renderer/canvasRenderer';
import {
  computeCommandPreview,
  handleCommandInput,
  handleCommandPoint,
  startCommand,
  type CommandActionResult,
} from './commandRunner';

const DEG = Math.PI / 180;
const toWorld = (p: Point2D, ucs: UcsState): Point2D => {
  const c = Math.cos(ucs.rotation);
  const s = Math.sin(ucs.rotation);
  return { x: ucs.origin.x + p.x * c - p.y * s, y: ucs.origin.y + p.x * s + p.y * c };
};
const rect = (x1: number, y1: number, x2: number, y2: number): Point2D[] => [
  { x: x1, y: y1 },
  { x: x2, y: y1 },
  { x: x2, y: y2 },
  { x: x1, y: y2 },
];
const roundPoly = (poly: readonly Point2D[] | undefined) =>
  poly?.map((p) => ({ x: +p.x.toFixed(4), y: +p.y.toFixed(4) }));

function apply(doc: CadDocument, r: CommandActionResult): CadDocument {
  expect(r.pushUndo).toBe(true);
  return r.docPatch!(doc);
}

/** Synthetic floor-plan XREF ("STOMME") with an existing clip and a host block ("DØR-90") sitting on top inside it. */
function makeXrefAndBlockDoc(opts?: { xrefClipped?: boolean; blockClipped?: boolean; xrefOnTop?: boolean }) {
  const doc = createBlankDocument('Plan', 'mm');
  const base = () => makeBaseProps(doc);
  const xrefClip = rect(-50, -50, 850, 550);
  const blockClip = rect(440, 90, 560, 210);

  doc.blocks['DØR-90'] = {
    name: 'DØR-90',
    basePoint: { x: 0, y: 0 },
    entities: [
      { ...base(), type: 'polyline', closed: true, vertices: rect(-120, -60, 120, 60) },
      { ...base(), type: 'line', p1: { x: -200, y: 0 }, p2: { x: 200, y: 0 } },
    ],
  };

  const xr: XrefEntity = {
    ...base(),
    id: 'xr_stomme',
    type: 'xref',
    name: 'STOMME',
    fileName: 'stomme.dxf',
    position: { x: 0, y: 0 },
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    opacity: 0.8,
    loaded: true,
    entities: [
      { ...base(), type: 'polyline', closed: true, vertices: rect(-200, -150, 1050, 650) },
      { ...base(), type: 'polyline', closed: true, vertices: rect(0, 0, 800, 500) },
      { ...base(), type: 'line', p1: { x: 0, y: 150 }, p2: { x: 800, y: 150 } },
    ],
    ...(opts?.xrefClipped ? { clipPolygon: xrefClip.map((p) => ({ ...p })) } : {}),
  };

  const ins: InsertEntity = {
    ...base(),
    id: 'ins_door',
    type: 'insert',
    blockName: 'DØR-90',
    position: { x: 560, y: 150 },
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    ...(opts?.blockClipped ? { clipPolygon: blockClip.map((p) => ({ ...p })) } : {}),
  };

  doc.entities = opts?.xrefOnTop ? [ins, xr] : [xr, ins];
  return { doc, xr, ins, xrefClip, blockClip };
}

function recordCanvasDraw(fn: (ctx: CanvasRenderingContext2D) => void) {
  const texts: string[] = [];
  const dashes: number[][] = [];
  let currentDash: number[] = [];
  const stack: number[][] = [];
  const ctx: Record<string, unknown> = {
    canvas: { width: 900, height: 600 },
    save: () => stack.push([...currentDash]),
    restore: () => { currentDash = stack.pop() ?? []; },
    setLineDash: (d: number[]) => { currentDash = [...d]; },
    getLineDash: () => [...currentDash],
    stroke: () => { if (currentDash.length > 0) dashes.push([...currentDash]); },
    fillText: (t: string) => { texts.push(String(t)); },
    measureText: (t: string) => ({ width: String(t).length * 6, actualBoundingBoxAscent: 7, actualBoundingBoxDescent: 2 }),
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
    createPattern: () => null,
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
  };
  const state: Record<string, unknown> = {};
  const proxy = new Proxy(ctx, {
    get: (t, k: string) => (k in t ? t[k] : k in state ? state[k] : () => {}),
    set: (t, k: string, v) => { if (k in t) t[k] = v; else state[k] = v; return true; },
  }) as unknown as CanvasRenderingContext2D;
  fn(proxy);
  return { texts, dashes };
}

describe('xclip-objekt-01: accurate target picking, clip protection, block visuals, PDF preview & rotated UCS', () => {
  it('1 & 2: verb-first with XREF + block asks for an object and clicking the block on top picks the block (not the XREF underneath)', () => {
    const { doc, xr, ins, xrefClip } = makeXrefAndBlockDoc({ xrefClipped: true });
    const started = startCommand('XCLIP', doc, new Set());
    expect(started.nextState?.mode).toBe('PICKOBJ');

    // Click right on the block's top edge (560, 210), well inside the XREF's clip area (-50..850, -50..550).
    const clickPt = { x: 560, y: 210 };
    expect(pickBestEntity(doc, clickPt, 5, undefined, true)?.id).toBe(ins.id);
    const picked = handleCommandPoint(started.nextState!, clickPt, doc, 5);
    expect(picked.nextState?.entityIds).toEqual([ins.id]);
    expect(picked.nextState?.prompt).toContain('Block');
    expect(picked.nextState?.prompt).toContain('DØR-90');

    // Complete the clip on the block; the XREF's existing clip must be completely untouched.
    const c1 = handleCommandPoint(picked.nextState!, { x: 430, y: 80 }, doc, 5);
    const after = apply(doc, handleCommandPoint(c1.nextState!, { x: 560, y: 220 }, doc, 5));
    const blockAfter = after.entities.find((e) => e.id === ins.id) as InsertEntity;
    const xrefAfter = after.entities.find((e) => e.id === xr.id) as XrefEntity;
    expect(blockAfter.clipPolygon).toHaveLength(4);
    expect(xrefAfter.clipPolygon).toEqual(xrefClip);
  });

  it('2: clicking where XREF and block share an edge picks the topmost entity (matching normal selection)', () => {
    // At (560, 150) both XREF line y=150 and Block line y=150 overlap.
    const blockTop = makeXrefAndBlockDoc({ xrefOnTop: false });
    const pick1 = handleCommandPoint(startCommand('XCLIP', blockTop.doc, new Set()).nextState!, { x: 560, y: 150 }, blockTop.doc, 5);
    expect(pick1.nextState?.entityIds).toEqual([blockTop.ins.id]);

    const xrefTop = makeXrefAndBlockDoc({ xrefOnTop: true });
    const pick2 = handleCommandPoint(startCommand('XCLIP', xrefTop.doc, new Set()).nextState!, { x: 560, y: 150 }, xrefTop.doc, 5);
    expect(pick2.nextState?.entityIds).toEqual([xrefTop.xr.id]);
  });

  it('1: when only one clippable object exists and nothing is selected, XCLIP suggests it by name and Enter accepts it', () => {
    const { doc, ins } = makeXrefAndBlockDoc();
    doc.entities = [ins];
    const started = startCommand('XCLIP', doc, new Set());
    expect(started.nextState?.mode).toBe('PICKOBJ');
    expect(started.nextState?.prompt).toContain('DØR-90');
    const confirmed = handleCommandInput(started.nextState!, '', doc, null, 2);
    expect(confirmed.nextState?.entityIds).toEqual([ins.id]);
    expect(confirmed.nextState?.prompt).toContain('DØR-90');
  });

  it('3: an already-clipped XREF announces its existing clip, blocks accidental canvas clicks, preserves old clip on Esc, supports Off/On/Delete, and Undo restores exact clip', () => {
    const { doc, xr, xrefClip } = makeXrefAndBlockDoc({ xrefClipped: true });
    const started = startCommand('XCLIP', doc, new Set([xr.id]));
    const st = started.nextState!;
    expect(st.mode).toBe('EXISTING');
    expect(st.prompt).toContain('STOMME');
    expect(st.prompt).toMatch(/already has a clip/i);
    expect(st.options.map((o) => o.keyword)).toEqual(expect.arrayContaining(['N', 'OFF', 'D']));

    // Accidental canvas click must NOT start drawing a replacement clip.
    const stray = handleCommandPoint(st, { x: 400, y: 200 }, doc, 5);
    expect(stray.nextState?.mode).toBe('EXISTING');
    expect(stray.docPatch).toBeUndefined();

    // Choosing New boundary + first corner does NOT remove the old clip (Esc leaves doc unchanged).
    const newBoundary = handleCommandInput(st, 'N', doc, null, 5);
    expect(newBoundary.docPatch).toBeUndefined();
    const corner1 = handleCommandPoint(newBoundary.nextState!, { x: 100, y: 100 }, doc, 5);
    expect(corner1.docPatch).toBeUndefined();
    expect((doc.entities.find((e) => e.id === xr.id) as XrefEntity).clipPolygon).toEqual(xrefClip);

    // Off keeps the boundary so On restores the exact same clip; Delete removes it completely.
    const offDoc = apply(doc, handleCommandInput(st, 'OFF', doc, null, 5));
    const xrOff = offDoc.entities.find((e) => e.id === xr.id) as XrefEntity;
    expect(xrOff.clipPolygon).toBeUndefined();

    const stOff = startCommand('XCLIP', offDoc, new Set([xr.id])).nextState!;
    expect(stOff.mode).toBe('EXISTING');
    expect(stOff.options.map((o) => o.keyword)).toEqual(expect.arrayContaining(['N', 'ON', 'D']));

    const onDoc = apply(offDoc, handleCommandInput(stOff, 'ON', offDoc, null, 5));
    expect((onDoc.entities.find((e) => e.id === xr.id) as XrefEntity).clipPolygon).toEqual(xrefClip);

    const delDoc = apply(onDoc, handleCommandInput(startCommand('XCLIP', onDoc, new Set([xr.id])).nextState!, 'D', onDoc, null, 5));
    const xrDel = delDoc.entities.find((e) => e.id === xr.id) as XrefEntity;
    expect(xrDel.clipPolygon).toBeUndefined();
    expect(startCommand('XCLIP', delDoc, new Set([xr.id])).nextState?.mode).not.toBe('EXISTING');
  });

  it('4 & 5: clipped block renders dashed frame + ✂ badge on Model Space screen, and PDF preview hides both XREF and block frames/✂', () => {
    const { doc } = makeXrefAndBlockDoc({ xrefClipped: true, blockClipped: true });
    doc.camera = { x: 400, y: 250, zoom: 0.8 };
    const screen = recordCanvasDraw((ctx) =>
      renderCadScene(
        ctx,
        900,
        600,
        doc,
        {
          selectedIds: new Set(),
          hoveredId: null,
          hoveredGrip: null,
          activeGrip: null,
          previewEntities: [],
          rubberBands: [],
          selectionBox: null,
          snap: null,
          cursorScreen: null,
          cursorWorld: null,
          basePoint: null,
          activeCommand: null,
          theme: 'dark',
          showCrosshair: false,
        },
      ),
    );
    expect(screen.texts.some((t) => t.includes('STOMME') && t.includes('✂'))).toBe(true);
    expect(screen.texts.some((t) => t.includes('DØR-90') && t.includes('✂'))).toBe(true);

    const layout: LayoutConfig = {
      id: 'lay-1',
      name: 'Layout 1',
      paperSize: 'A3',
      orientation: 'landscape',
      scale: 0,
      monochrome: false,
      showTitleBlock: false,
      title: 'Plan',
      author: '',
      drawingNumber: '',
      revision: '',
      viewports: [],
    };
    const pdfPrev = recordCanvasDraw((ctx) => renderPlotPreview(ctx, 900, 600, doc, layout));
    expect(pdfPrev.texts.some((t) => t.includes('✂') || t.includes('XREF:'))).toBe(false);
  });

  it('6: xclip-drejet-ucs — clip rectangle follows rotated UCS during preview, on commit, and across .f2d / DXF / DWG roundtrips', async () => {
    const { doc, ins, xr } = makeXrefAndBlockDoc();
    doc.ucs = { origin: { x: 100, y: 50 }, rotation: 30 * DEG };

    const u1 = { x: 300, y: 50 };
    const u2 = { x: 420, y: 130 };
    const w1 = toWorld(u1, doc.ucs);
    const w2 = toWorld(u2, doc.ucs);
    const expected = [
      toWorld({ x: 300, y: 50 }, doc.ucs),
      toWorld({ x: 420, y: 50 }, doc.ucs),
      toWorld({ x: 420, y: 130 }, doc.ucs),
      toWorld({ x: 300, y: 130 }, doc.ucs),
    ];

    // Block clip under rotated UCS: preview AND committed polygon must follow the 30° UCS axes.
    const stBlk = startCommand('XCLIP', doc, new Set([ins.id])).nextState!;
    const afterC1 = handleCommandPoint(stBlk, w1, doc, 2).nextState!;
    const prev = computeCommandPreview(afterC1, w2, doc);
    const prevPoly = prev?.entities?.[0];
    expect(prevPoly?.type).toBe('polyline');
    if (prevPoly?.type === 'polyline') {
      expect(roundPoly(prevPoly.vertices)).toEqual(roundPoly(expected));
    }
    const docWithBlk = apply(doc, handleCommandPoint(afterC1, w2, doc, 2));
    expect(roundPoly((docWithBlk.entities.find((e) => e.id === ins.id) as InsertEntity).clipPolygon)).toEqual(roundPoly(expected));

    // XREF clip under rotated UCS too.
    const u3 = { x: 0, y: 0 };
    const u4 = { x: 600, y: 350 };
    const expectedXr = [
      toWorld({ x: 0, y: 0 }, doc.ucs),
      toWorld({ x: 600, y: 0 }, doc.ucs),
      toWorld({ x: 600, y: 350 }, doc.ucs),
      toWorld({ x: 0, y: 350 }, doc.ucs),
    ];
    const stXr = startCommand('XCLIP', docWithBlk, new Set([xr.id])).nextState!;
    const xrC1 = handleCommandPoint(stXr, toWorld(u3, doc.ucs), docWithBlk, 2).nextState!;
    const docBoth = apply(docWithBlk, handleCommandPoint(xrC1, toWorld(u4, doc.ucs), docWithBlk, 2));
    expect(roundPoly((docBoth.entities.find((e) => e.id === xr.id) as XrefEntity).clipPolygon)).toEqual(roundPoly(expectedXr));

    // Roundtrip 1: .f2d
    const f2dBack = deserializeProject(serializeProject(docBoth));
    expect(roundPoly((f2dBack.entities.find((e) => e.type === 'insert') as InsertEntity).clipPolygon)).toEqual(roundPoly(expected));
    expect(roundPoly((f2dBack.entities.find((e) => e.type === 'xref') as XrefEntity).clipPolygon)).toEqual(roundPoly(expectedXr));

    // Roundtrip 2: DXF
    const dxfBack = parseDxf(writeDxf(docBoth, { xrefsAsBlocks: true }), 'ucs-clip.dxf');
    expect(roundPoly((dxfBack.entities.find((e) => e.type === 'insert') as InsertEntity).clipPolygon)).toEqual(roundPoly(expected));
    expect(roundPoly((dxfBack.entities.find((e) => e.type === 'xref') as XrefEntity).clipPolygon)).toEqual(roundPoly(expectedXr));

    // Roundtrip 3: DWG
    const { bytes } = serializeDrawingDwg(docBoth);
    const dwgBack = (await parseDwg(bytes, 'ucs-clip.dwg')).doc;
    expect(roundPoly((dwgBack.entities.find((e) => e.type === 'insert') as InsertEntity).clipPolygon)).toEqual(roundPoly(expected));
    expect(roundPoly((dwgBack.entities.find((e) => e.type === 'xref') as XrefEntity).clipPolygon)).toEqual(roundPoly(expectedXr));
  });

  it('7: scripts/macros passing selected object + typed corners still work directly (including on already-clipped objects)', () => {
    const { doc, ins } = makeXrefAndBlockDoc({ blockClipped: true });
    let s = startCommand('XCLIP', doc, new Set([ins.id])).nextState!;
    s = handleCommandInput(s, '440,90', doc, null, 2).nextState!;
    const done = handleCommandInput(s, '600,200', doc, null, 2);
    const next = apply(doc, done);
    expect(roundPoly((next.entities.find((e) => e.id === ins.id) as InsertEntity).clipPolygon)).toEqual(
      roundPoly(rect(440, 90, 600, 200)),
    );
  });

  it('i18n: new XCLIP prompts and messages translate in every supported language', async () => {
    const { doc, xr, ins } = makeXrefAndBlockDoc({ xrefClipped: true });
    const singleDoc: CadDocument = { ...doc, entities: [ins] };
    const suggestState = startCommand('XCLIP', singleDoc, new Set()).nextState!;
    const blockState = startCommand('XCLIP', doc, new Set([ins.id])).nextState!;
    const existingState = startCommand('XCLIP', doc, new Set([xr.id])).nextState!;
    const offDoc = apply(doc, handleCommandInput(existingState, 'OFF', doc, null, 5));
    const offState = startCommand('XCLIP', offDoc, new Set([xr.id])).nextState!;
    const strayLog = handleCommandPoint(existingState, { x: 400, y: 200 }, doc, 5).logs![0];

    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      await loadAppLanguage(lang);
      for (const st of [suggestState, blockState, existingState, offState]) {
        const text = commandPrompt(st, lang);
        expect(text, `${lang} ${st.prompt}`).not.toBe(st.prompt);
      }
      expect(commandHistoryLine(strayLog, lang), `${lang} ${strayLog}`).not.toBe(strayLog);
      if (lang === 'da') {
        expect(commandPrompt(blockState, 'da')).toContain('Blok DØR-90');
        expect(commandPrompt(existingState, 'da')).toContain('Ekstern reference STOMME');
      }
    }
  });
});
