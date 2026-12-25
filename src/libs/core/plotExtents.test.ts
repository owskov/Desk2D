import { describe, expect, it } from 'vitest';
import {
  clearDocumentSceneIndexCache,
  createBlankDocument,
  documentBBox,
  isEntityPlotted,
  plotExtents,
  plotsAnything,
  sheetPrintsNothing,
  type CadDocument,
  type CadEntity,
  type InsertEntity,
  type LayoutConfig,
  type XrefEntity,
} from '@core/index';
import { expectGrowth } from '../../test-support/growth';
import { checkSheetFit, computeTiledPdfGrid, exportDocumentToPdf, exportMultiLayoutPdf, modelPlotExtents } from '@export/index';
import { batchPdfPrintsNothing, buildBatchPdfExport } from '@export/batchFileOps';
import { viewportFitBox } from '../renderer/canvasRenderer';
import { nestParts2D } from '@cam/nestingEngine';
import { nestSheetsOnlyDoc } from '@cam/nestExport';

// A 120 × 60 mm bracket on layer 0, and a DEFPOINTS frame line 4 m away (as left by a nest or an imported drawing).
const base = { color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1 } as const;
const PT_PER_MM = 72 / 25.4;

function bracket(): CadDocument {
  const doc = createBlankDocument('mm');
  doc.name = 'Bracket B7';
  doc.layers = [
    ...doc.layers,
    { ...doc.layers[0], name: 'DEFPOINTS', printable: false },
    { ...doc.layers[0], name: 'NOPLOT', printable: false },
  ];
  doc.entities = [
    { ...base, id: 'part', type: 'polyline', layer: '0', closed: true, vertices: [{ x: 0, y: 0 }, { x: 120, y: 0 }, { x: 120, y: 60 }, { x: 0, y: 60 }] },
    { ...base, id: 'far', type: 'line', layer: 'DEFPOINTS', p1: { x: 4000, y: 3000 }, p2: { x: 4100, y: 3000 } },
  ] as CadEntity[];
  return doc;
}

function sheet(doc: CadDocument, patch: Partial<LayoutConfig>): LayoutConfig {
  const layout = { ...doc.layouts[1], viewports: [], paperEntities: [], showTitleBlock: true, paperSize: 'A3', orientation: 'landscape', ...patch } as LayoutConfig;
  doc.layouts = [layout];
  return layout;
}

/** Bounds (pt) of every stroke drawn inside the model window of the first page, and that window. */
function modelInk(pdf: Uint8Array) {
  const text = new TextDecoder('latin1').decode(pdf);
  const clip = /(-?[\d.]+) (-?[\d.]+) ([\d.]+) ([\d.]+) re W n/.exec(text)!;
  const [x, y, w, h] = clip.slice(1, 5).map(Number);
  const start = clip.index + clip[0].length;
  const body = text.slice(start, text.indexOf('\nQ', start));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, points = 0;
  for (const m of body.matchAll(/(-?[\d.]+) (-?[\d.]+) [ml]\b/g)) {
    const px = Number(m[1]);
    const py = Number(m[2]);
    points++;
    minX = Math.min(minX, px); maxX = Math.max(maxX, px);
    minY = Math.min(minY, py); maxY = Math.max(maxY, py);
  }
  return { window: { x, y, w, h }, points, width: maxX - minX, height: maxY - minY, minX, minY, maxX, maxY };
}

describe('plotExtents: what prints decides where the drawing sits on the sheet', () => {
  it('leaves out Plot-off layers, so a far DEFPOINTS line no longer moves or shrinks the part', () => {
    const doc = bracket();
    expect(modelPlotExtents(doc)).toEqual({ minX: 0, minY: 0, maxX: 120, maxY: 60 });
    // Zoom on screen still frames everything visible.
    expect(documentBBox(doc).maxX).toBe(4100);
  });

  it('1:1 on A3: no sheet warning, and the PDF prints the part full size inside the sheet (was empty)', () => {
    const doc = bracket();
    const layout = sheet(doc, { scale: 1 });
    expect(checkSheetFit(doc, layout)).toBeNull();
    const ink = modelInk(exportDocumentToPdf(doc, layout));
    expect(ink.points).toBeGreaterThan(0);
    expect(ink.width / PT_PER_MM).toBeCloseTo(120, 1);
    expect(ink.height / PT_PER_MM).toBeCloseTo(60, 1);
    expect(ink.minX).toBeGreaterThanOrEqual(ink.window.x);
    expect(ink.maxX).toBeLessThanOrEqual(ink.window.x + ink.window.w);
    expect(ink.minY).toBeGreaterThanOrEqual(ink.window.y);
    expect(ink.maxY).toBeLessThanOrEqual(ink.window.y + ink.window.h);
  });

  it('Fit to sheet fills the window with the part (was a dot in one corner)', () => {
    const doc = bracket();
    const layout = sheet(doc, { scale: 0 });
    const ink = modelInk(exportDocumentToPdf(doc, layout));
    // The PDF fits 90 % of the window; the 2:1 part is limited by the window width.
    expect(ink.width).toBeCloseTo(Math.min(ink.window.w, ink.window.h * 2) * 0.9, 0);
  });

  it('the sheet warning suggests the scale the part needs, not one for the DEFPOINTS line', () => {
    const doc = bracket();
    const issue = checkSheetFit(doc, sheet(doc, { scale: 1, paperSize: 'A4', showTitleBlock: true }), modelPlotExtents(doc));
    // 120 × 60 mm fits A4 at 1:1 too.
    expect(issue).toBeNull();
    doc.entities[0] = { ...doc.entities[0], vertices: [{ x: 0, y: 0 }, { x: 500, y: 0 }, { x: 500, y: 60 }, { x: 0, y: 60 }] } as CadEntity;
    expect(checkSheetFit(doc, sheet(doc, { scale: 1, paperSize: 'A4' }))?.scale).toBe(2);
  });

  it('two parts far apart at 1:1: the warning says the page would be empty, and the PDF is empty (User Test R3 N7)', () => {
    const doc = bracket();
    doc.entities.push({ ...doc.entities[0], id: 'copy', vertices: (doc.entities[0] as CadEntity & { vertices: { x: number; y: number }[] }).vertices.map((v) => ({ x: v.x + 4400, y: v.y })) } as CadEntity);
    const layout = sheet(doc, { scale: 1 });
    const issue = checkSheetFit(doc, layout);
    expect(issue?.empty).toBe(true);
    expect(modelInk(exportDocumentToPdf(doc, layout)).points).toBe(0);
    // One part 450 mm wide on A3 at 1:1 is cut off, not missed: the page is not empty.
    doc.entities = [{ ...doc.entities[0], vertices: [{ x: 0, y: 0 }, { x: 450, y: 0 }, { x: 450, y: 60 }, { x: 0, y: 60 }] } as CadEntity];
    expect(checkSheetFit(doc, layout)?.empty).toBe(false);
  });

  it('tiled print covers the part only: one sheet instead of a poster of empty pages', () => {
    const grid = computeTiledPdfGrid(bracket(), { paperSize: 'A4', orientation: 'landscape', scale: 1 });
    expect(grid.totalSheets).toBe(1);
  });

  it('hidden and frozen layers, hidden objects and viewport-frozen layers do not count either', () => {
    const doc = bracket();
    const far = (id: string, layer: string, visible = true) =>
      ({ ...base, id, type: 'line', layer, visible, p1: { x: -9000, y: 0 }, p2: { x: -8000, y: 0 } }) as CadEntity;
    doc.layers.push({ ...doc.layers[0], name: 'OFF', visible: false }, { ...doc.layers[0], name: 'ICE', frozen: true }, { ...doc.layers[0], name: 'VPF' });
    doc.entities.push(far('off', 'OFF'), far('ice', 'ICE'), far('hid', '0', false));
    expect(plotExtents(doc)).toEqual({ minX: 0, minY: 0, maxX: 120, maxY: 60 });
    doc.entities.push(far('vpf', 'VPF'));
    expect(plotExtents(doc)?.minX).toBe(-9000);
    expect(plotExtents(doc, doc.entities, { frozenLayers: ['vpf'] })?.minX).toBe(0);
  });

  it('inside blocks: contents on Plot-off layers are left out, layer 0 contents follow the block layer', () => {
    const doc = bracket();
    doc.blocks.FRAME = {
      name: 'FRAME',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...base, id: 'b-part', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } },
        { ...base, id: 'b-frame', type: 'line', layer: 'DEFPOINTS', p1: { x: 0, y: 0 }, p2: { x: 0, y: 5000 } },
      ],
    } as never;
    const insert = (id: string, layer: string, x: number) =>
      ({ ...base, id, type: 'insert', layer, blockName: 'FRAME', position: { x, y: 0 }, rotation: 0, scaleX: 1, scaleY: 1 }) as CadEntity;
    doc.entities = [doc.entities[0], insert('ins', '0', 200)];
    // The DEFPOINTS line inside the block is left out; its layer-0 line prints.
    expect(plotExtents(doc)).toEqual({ minX: 0, minY: 0, maxX: 250, maxY: 60 });
    // A block on a Plot-off layer: its layer-0 contents take that layer and do not print.
    doc.entities = [doc.entities[0], insert('ins', 'NOPLOT', 200)];
    expect(plotExtents(doc)).toEqual({ minX: 0, minY: 0, maxX: 120, maxY: 60 });
    expect(isEntityPlotted(doc.entities[1], doc)).toBe(false);
  });

  it('without a Plot-off layer the extents are exactly the visible extents (no change for ordinary drawings)', () => {
    const doc = bracket();
    doc.layers = doc.layers.map((l) => ({ ...l, printable: true }));
    expect(plotExtents(doc)).toEqual(documentBBox(doc));
  });

  it('without any host Plot-off layer, Plot-off layers inside an XREF (or in a block) do not shrink PDF Fit or FIT viewports', () => {
    clearDocumentSceneIndexCache();
    const doc = createBlankDocument('mm');
    // Host has NO Plot-off layers (as in an opened DXF/DWG without DEFPOINTS or after PURGE).
    doc.layers = [{ ...doc.layers[0], name: '0', printable: true }];
    const plate = { ...base, id: 'plate', type: 'polyline', layer: '0', closed: true, vertices: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 }] } as CadEntity;
    const xr: XrefEntity = {
      ...base,
      id: 'xr_np',
      type: 'xref',
      layer: '0',
      name: 'XR_NP',
      fileName: 'xr_np.dxf',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      loaded: true,
      opacity: 0.7,
      layers: [
        { ...doc.layers[0], name: 'XR_DRAW', printable: true },
        { ...doc.layers[0], name: 'XR_HELP', printable: false },
      ],
      entities: [
        { ...base, id: 'xr_vis', type: 'line', layer: 'XR_DRAW', p1: { x: 0, y: 0 }, p2: { x: 200, y: 0 } } as CadEntity,
        { ...base, id: 'xr_noplot', type: 'line', layer: 'XR_HELP', p1: { x: 9000, y: 9000 }, p2: { x: 9100, y: 9000 } } as CadEntity,
      ],
    } as XrefEntity;
    doc.entities = [plate, xr];

    expect(plotExtents(doc)).toEqual({ minX: 0, minY: 0, maxX: 200, maxY: 100 });
    expect(modelPlotExtents(doc)).toEqual({ minX: 0, minY: 0, maxX: 200, maxY: 100 });
    expect(viewportFitBox(doc, []).size.width).toBeCloseTo(200, 5);

    const layout = sheet(doc, { scale: 0, showTitleBlock: false });
    const ink = modelInk(exportDocumentToPdf(doc, layout));
    // Plate is 200 × 100 on A3 landscape: should fill ~90% of the window, NOT shrink to ~15 pt!
    expect(ink.width).toBeGreaterThan(ink.window.w * 0.6);

    // Same when the XREF lives inside a host block (both small and >128 drawings).
    const blkDoc = createBlankDocument('mm');
    blkDoc.layers = [{ ...blkDoc.layers[0], name: '0', printable: true }];
    blkDoc.blocks.WITH_NP_XR = { name: 'WITH_NP_XR', basePoint: { x: 0, y: 0 }, entities: [xr] };
    blkDoc.entities = [
      plate,
      ...Array.from({ length: 140 }, (_, i) => ({ ...base, id: `m${i}`, type: 'line', layer: '0', p1: { x: i, y: 10 }, p2: { x: i + 1, y: 10 } } as CadEntity)),
      { ...base, id: 'ins_xr', type: 'insert', layer: '0', blockName: 'WITH_NP_XR', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity,
    ];
    expect(plotExtents(blkDoc)).toEqual({ minX: 0, minY: 0, maxX: 200, maxY: 100 });
  });

  it('without any host Plot-off layer, an unloaded XREF is ignored by plotExtents and triggers sheetPrintsNothing', () => {
    const doc = createBlankDocument('mm');
    doc.layers = [{ ...doc.layers[0], name: '0', printable: true }];
    const unloaded: XrefEntity = {
      ...base,
      id: 'xr_unloaded',
      type: 'xref',
      layer: '0',
      name: 'XR_UNL',
      fileName: 'xr_unl.dxf',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      loaded: false,
      opacity: 0.7,
      entities: [
        { ...base, id: 'u_line', type: 'line', layer: '0', p1: { x: 9000, y: 9000 }, p2: { x: 9100, y: 9000 } } as CadEntity,
      ],
    } as XrefEntity;
    // Drawing with ONLY an unloaded XREF prints nothing -> warns instead of writing an empty PDF!
    doc.entities = [unloaded];
    expect(plotExtents(doc)).toBeNull();
    expect(sheetPrintsNothing(doc)).toBe(true);

    // Drawing with a plate + far unloaded XREF frames only the plate.
    const plate = { ...base, id: 'plate', type: 'polyline', layer: '0', closed: true, vertices: [{ x: 0, y: 0 }, { x: 200, y: 0 }, { x: 200, y: 100 }, { x: 0, y: 100 }] } as CadEntity;
    const withPlate: CadDocument = { ...doc, entities: [plate, unloaded] };
    expect(plotExtents(withPlate)).toEqual({ minX: 0, minY: 0, maxX: 200, maxY: 100 });
    expect(viewportFitBox(withPlate, []).size.width).toBeCloseTo(200, 5);
    expect(sheetPrintsNothing(withPlate)).toBe(false);

    // Drawing with ONLY an XREF whose entities are all on Plot-off layers also triggers sheetPrintsNothing.
    const onlyNoPlotXref: CadDocument = {
      ...doc,
      entities: [{
        ...unloaded,
        id: 'xr_only_np',
        loaded: true,
        layers: [{ ...doc.layers[0], name: 'XR_NP', printable: false }],
        entities: [{ ...base, id: 'np_l', type: 'line', layer: 'XR_NP', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as CadEntity],
      } as XrefEntity],
    };
    expect(plotExtents(onlyNoPlotXref)).toBeNull();
    expect(sheetPrintsNothing(onlyNoPlotXref)).toBe(true);
  });
});

describe('clipped XREFs and blocks with nothing printable inside the clip', () => {
  const rect = (x0: number, y0: number, x1: number, y1: number) => [
    { x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 },
  ];
  const makeLine = (id: string, layer: string, x1: number, y1: number, x2: number, y2: number): CadEntity =>
    ({ ...base, id, type: 'line', layer, p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;

  it('clipped XREF whose clip holds only Plot-off lines warns nothing prints and never bloats extents', () => {
    const doc = createBlankDocument('mm');
    doc.layers = [
      { ...doc.layers[0], name: '0', printable: true },
      { ...doc.layers[0], name: 'WALL', printable: true },
      { ...doc.layers[0], name: 'DEFPOINTS', printable: false },
    ];
    const xr: XrefEntity = {
      ...base,
      id: 'xr_empty_clip',
      type: 'xref',
      layer: '0',
      name: 'XR_CLIP',
      fileName: 'xr_clip.dxf',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      loaded: true,
      opacity: 0.7,
      clipPolygon: rect(480, 480, 620, 520),
      entities: [
        makeLine('wall_out', 'WALL', 0, 0, 100, 0),
        makeLine('def_in', 'DEFPOINTS', 500, 500, 600, 500),
      ],
    } as XrefEntity;

    // Alone: nothing inside the clip prints -> plotExtents is null and sheetPrintsNothing warns.
    doc.entities = [xr];
    expect(plotExtents(doc)).toBeNull();
    expect(plotsAnything(doc)).toBe(false);
    expect(sheetPrintsNothing(doc)).toBe(true);

    // Alongside a real 100x100 part at origin: extents stay 0..100, not bloated to 620x520.
    const part = { ...base, id: 'part', type: 'polyline', layer: '0', closed: true, vertices: rect(0, 0, 100, 100) } as CadEntity;
    const withPart: CadDocument = { ...doc, entities: [part, xr] };
    expect(plotExtents(withPart)).toEqual({ minX: 0, minY: 0, maxX: 100, maxY: 100 });
    expect(sheetPrintsNothing(withPart)).toBe(false);
  });

  it('clipped XREF with diagonal bbox overlap or rotated transform tests exact clip intersection and xlines', () => {
    const doc = createBlankDocument('mm');
    doc.layers = [{ ...doc.layers[0], name: '0', printable: true }];
    // Diagonal line from (450, 550) to (650, 525) has bbox overlapping [480..620, 480..520] only if y dips;
    // use (450, 470) to (650, 560) vs clip [560..620, 460..490]: bbox overlaps, line stays above clip!
    const xrMiss: XrefEntity = {
      ...base,
      id: 'xr_miss',
      type: 'xref',
      layer: '0',
      name: 'XR_MISS',
      fileName: 'xr_miss.dxf',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      loaded: true,
      opacity: 0.7,
      clipPolygon: rect(560, 460, 620, 490),
      entities: [
        makeLine('diag_miss', '0', 450, 470, 650, 560),
        { ...base, id: 'xl_miss', type: 'xline', layer: '0', origin: { x: 0, y: 0 }, dir: { x: 0, y: 1 } } as CadEntity,
      ],
    } as XrefEntity;
    doc.entities = [xrMiss];
    expect(plotExtents(doc)).toBeNull();
    expect(plotsAnything(doc)).toBe(false);
    expect(sheetPrintsNothing(doc)).toBe(true);

    // Rotated 90 deg XREF: local (10..20, 0) -> world (0, 10..20).
    const xrRotHit: XrefEntity = {
      ...xrMiss,
      id: 'xr_rot',
      rotation: Math.PI / 2,
      clipPolygon: rect(-10, 5, 10, 25),
      entities: [makeLine('local_x', '0', 10, 0, 20, 0)],
    };
    doc.entities = [xrRotHit];
    expect(plotExtents(doc)).toEqual({ minX: -10, minY: 5, maxX: 10, maxY: 25 });
    expect(sheetPrintsNothing(doc)).toBe(false);

    // Same rotated XREF clipped at world x=10..20 (where the unrotated line would be, but rotated line is NOT):
    doc.entities = [{ ...xrRotHit, clipPolygon: rect(5, -10, 25, 10) }];
    expect(plotExtents(doc)).toBeNull();
    expect(sheetPrintsNothing(doc)).toBe(true);

    // Clipped XREF with a plotted xline that DOES cross the clip prints.
    doc.entities = [{
      ...xrMiss,
      entities: [{ ...base, id: 'xl_hit', type: 'xline', layer: '0', origin: { x: 590, y: 0 }, dir: { x: 0, y: 1 } } as CadEntity],
    }];
    expect(plotExtents(doc)).toEqual({ minX: 560, minY: 460, maxX: 620, maxY: 490 });
    expect(sheetPrintsNothing(doc)).toBe(false);
  });

  it('clipped block with nothing printable inside clip warns nothing prints and excludes empty frame/origin (with or without Plot-off layers)', () => {
    for (const withPlotOffLayer of [false, true]) {
      const doc = createBlankDocument('mm');
      doc.layers = [
        { ...doc.layers[0], name: '0', printable: true },
        ...(withPlotOffLayer ? [{ ...doc.layers[0], name: 'DEFPOINTS', printable: false }] : []),
      ];
      doc.blocks.PART = {
        name: 'PART',
        basePoint: { x: 0, y: 0 },
        entities: [
          makeLine('b_out', '0', 0, 0, 50, 0),
          ...(withPlotOffLayer ? [makeLine('b_np', 'DEFPOINTS', 500, 500, 560, 500)] : []),
          { ...base, id: 'b_xl_miss', type: 'xline', layer: '0', origin: { x: 0, y: 0 }, dir: { x: 0, y: 1 } } as CadEntity,
        ],
      };
      const clippedBlk: InsertEntity = {
        ...base,
        id: 'ins_empty_clip',
        type: 'insert',
        layer: '0',
        blockName: 'PART',
        position: { x: 500, y: 500 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        clipPolygon: rect(1000, 1000, 1100, 1100),
      };
      // Alone: nothing prints!
      doc.entities = [clippedBlk];
      expect(plotExtents(doc), `withPlotOff=${withPlotOffLayer}`).toBeNull();
      expect(plotsAnything(doc), `withPlotOff=${withPlotOffLayer}`).toBe(false);
      expect(sheetPrintsNothing(doc), `withPlotOff=${withPlotOffLayer}`).toBe(true);

      // Alongside a real 100x100 part: neither clip frame nor block origin (500,500) bloats extents.
      const real = { ...base, id: 'real', type: 'polyline', layer: '0', closed: true, vertices: rect(0, 0, 100, 100) } as CadEntity;
      expect(plotExtents({ ...doc, entities: [real, clippedBlk] })).toEqual({ minX: 0, minY: 0, maxX: 100, maxY: 100 });

      // Nested clipped block inside an unclipped outer block also returns null when nothing survives.
      doc.blocks.WRAP = { name: 'WRAP', basePoint: { x: 0, y: 0 }, entities: [clippedBlk] };
      doc.entities = [{
        ...base, id: 'outer', type: 'insert', layer: '0', blockName: 'WRAP', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0,
      } as InsertEntity];
      expect(plotExtents(doc), `nested withPlotOff=${withPlotOffLayer}`).toBeNull();
      expect(sheetPrintsNothing(doc), `nested withPlotOff=${withPlotOffLayer}`).toBe(true);
    }
  });

  it('stays fast (linear growth) on large clipped XREFs with thousands of entities outside the clip', () => {
    const makeLargeXrefDoc = (n: number): CadDocument => {
      const doc = createBlankDocument('mm');
      doc.layers = [
        { ...doc.layers[0], name: '0', printable: true },
        { ...doc.layers[0], name: 'DEFPOINTS', printable: false },
      ];
      const ents: CadEntity[] = [];
      for (let i = 0; i < n; i++) {
        const x = (i % 200) * 10;
        const y = Math.floor(i / 200) * 10;
        ents.push(makeLine(`l${i}`, '0', x, y, x + 5, y));
      }
      ents.push(makeLine('np_in', 'DEFPOINTS', 50_010, 50_010, 50_050, 50_010));
      const xr: XrefEntity = {
        ...base,
        id: 'xr_big',
        type: 'xref',
        layer: '0',
        name: 'XR_BIG',
        fileName: 'xr_big.dxf',
        position: { x: 0, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        loaded: true,
        opacity: 0.7,
        clipPolygon: rect(50_000, 50_000, 50_100, 50_100),
        entities: ents,
      } as XrefEntity;
      doc.entities = [xr];
      return doc;
    };
    const d5k = makeLargeXrefDoc(5000);
    const d20k = makeLargeXrefDoc(20000);
    expectGrowth({
      label: 'plotExtents on large empty-clipped XREF (5k -> 20k)',
      sizes: [5000, 20000],
      prepare: (n) => (n === 5000 ? d5k : d20k),
      measure: (d) => plotExtents(d),
      check: (bb) => expect(bb).toBeNull(),
    });
  });
});

describe('sheetPrintsNothing: say so instead of writing an empty PDF', () => {
  const onlyDefpoints = () => {
    const doc = bracket();
    doc.entities = doc.entities.map((e) => ({ ...e, layer: 'DEFPOINTS' }));
    return doc;
  };

  it('is true when every object is on a Plot-off layer, false for an empty drawing or one that prints', () => {
    expect(sheetPrintsNothing(onlyDefpoints())).toBe(true);
    expect(sheetPrintsNothing(bracket())).toBe(false);
    const empty = createBlankDocument('mm');
    empty.entities = [];
    expect(sheetPrintsNothing(empty)).toBe(false);
  });

  it('a sheet with its own printing content or a viewport that prints is not empty', () => {
    const doc = onlyDefpoints();
    const titleLine = { ...base, id: 'tb', type: 'line', layer: '0', p1: { x: 10, y: 10 }, p2: { x: 100, y: 10 } } as CadEntity;
    expect(sheetPrintsNothing(doc, sheet(doc, { paperEntities: [titleLine] }))).toBe(false);
    expect(sheetPrintsNothing(doc, sheet(doc, { paperEntities: [{ ...titleLine, layer: 'DEFPOINTS' }] }))).toBe(true);
    const printing = bracket();
    const vp = { id: 'vp', x: 20, y: 40, width: 100, height: 100, scale: 1, camera: { x: 60, y: 30, zoom: 1 }, locked: false, frozenLayers: ['0'] };
    expect(sheetPrintsNothing(printing, sheet(printing, { viewports: [vp as never] }))).toBe(true);
    expect(sheetPrintsNothing(printing, sheet(printing, { viewports: [vp as never, { ...vp, id: 'vp2', frozenLayers: [] } as never] }))).toBe(false);
  });

  it('Batch Export leaves empty sheets out with a notice, and stops with the reason when all are empty', () => {
    const cfg = { paperSize: 'A3', orientation: 'landscape', monochrome: false, includeTitleBlock: true, includeLayers: false, pdfA: false, useDocLayoutSettings: false, includeAllLayouts: false } as const;
    const good = { doc: bracket() };
    const empty = { doc: { ...onlyDefpoints(), name: 'Frames only' } };
    expect(batchPdfPrintsNothing([empty], false)).toBe(true);
    expect(batchPdfPrintsNothing([empty, good], false)).toBe(false);
    const result = buildBatchPdfExport([good, empty], 'merged', cfg);
    expect(result.count).toBe(1);
    expect(result.notices.some((n) => /^Frames_only: nothing on this sheet prints/.test(n) || /^Frames only: nothing on this sheet prints/.test(n))).toBe(true);
    expect(() => buildBatchPdfExport([empty], 'zip', { ...cfg, lang: 'da' })).toThrow(/Intet på dette ark bliver udskrevet/);
  });

  it('Publish of a sheet that prints keeps working, also when the drawing has DEFPOINTS objects', () => {
    const doc = bracket();
    const layout = sheet(doc, { scale: 0 });
    const pdf = exportMultiLayoutPdf(doc, [layout.id]);
    expect(modelInk(pdf).points).toBeGreaterThan(0);
  });
});

describe('after NEST: the dashed sheet frames on DEFPOINTS', () => {
  function nested() {
    const doc = createBlankDocument('mm');
    doc.name = 'Brackets';
    const plate = { ...base, id: 'plate', type: 'polyline', layer: '0', closed: true, vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 60 }, { x: 0, y: 60 }] } as CadEntity;
    const disc = { ...base, id: 'disc', type: 'circle', layer: '0', center: { x: 200, y: 50 }, radius: 15 } as CadEntity;
    doc.entities.push(plate, disc);
    const res = nestParts2D(doc, ['plate', 'disc'], {
      sheetWidth: 600, sheetHeight: 400, spacing: 5, timeBudgetMs: 1500, quantities: { plate: 3, disc: 4 }, origin: { x: 400, y: 0 },
    });
    expect(res.placedCount).toBe(7);
    return res.doc;
  }

  it('do not frame the plot; Sheets only fits exactly as before (it has no frames), the whole drawing fits its parts', () => {
    const doc = nested();
    const frames = doc.entities.filter((e) => e.nestCopy?.role === 'sheet');
    expect(frames.length).toBeGreaterThan(0);
    expect(frames.every((e) => !isEntityPlotted(e, doc))).toBe(true);
    // Sheets only: the same extents as everything visible, i.e. the same Fit as today.
    const sheets = nestSheetsOnlyDoc(doc);
    expect(plotExtents(sheets)).toEqual(documentBBox(sheets));
    // Whole drawing: originals and packed parts, not the empty frame margin.
    const whole = plotExtents(doc)!;
    const parts = plotExtents(doc, doc.entities.filter((e) => e.nestCopy?.role !== 'sheet'))!;
    expect(whole).toEqual(parts);
    expect(sheetPrintsNothing(doc)).toBe(false);
    for (const d of [doc, sheets]) {
      const layout = sheet(d, { scale: 0 });
      const ink = modelInk(exportDocumentToPdf(d, layout));
      expect(ink.points).toBeGreaterThan(0);
      expect(ink.minX).toBeGreaterThanOrEqual(ink.window.x);
      expect(ink.maxX).toBeLessThanOrEqual(ink.window.x + ink.window.w);
    }
  });
});

describe('the new texts are shown in every UI language', () => {
  it('message, button, notices and the history line of PLOT, PUBLISH, EXPORTALLPDF and ETRANSMIT', async () => {
    const { SUPPORTED_APP_LANGUAGES, loadAppLanguage } = await import('@core/i18n');
    const { commandHistoryLine } = await import('@core/commandDisplay');
    const { nothingToPrintLine, nothingToPrintInDrawingsText, nothingToPrintText, openLayersLabel, sheetLeftOutText, noPackagePdfText } = await import('./plotExtents');
    await Promise.all(SUPPORTED_APP_LANGUAGES.map((l) => loadAppLanguage(l)));
    expect(SUPPORTED_APP_LANGUAGES).toHaveLength(13);
    for (const cmd of ['PLOT', 'PUBLISH', 'EXPORTALLPDF', 'ETRANSMIT'] as const) expect(nothingToPrintLine(cmd)).toBe(`${cmd}: ${nothingToPrintText('en')}`);
    for (const lang of SUPPORTED_APP_LANGUAGES) {
      if (lang === 'en') continue;
      const shown = commandHistoryLine(nothingToPrintLine('PUBLISH'), lang);
      expect(shown.startsWith('PUBLISH'), lang).toBe(true);
      expect(shown.endsWith(nothingToPrintText(lang)), lang).toBe(true);
      expect(nothingToPrintText(lang), lang).not.toBe(nothingToPrintText('en'));
      expect(nothingToPrintText(lang), lang).toContain('DEFPOINTS');
      expect(openLayersLabel(lang), lang).not.toBe(openLayersLabel('en'));
      expect(noPackagePdfText(lang), lang).not.toBe(noPackagePdfText('en'));
      expect(sheetLeftOutText('Part', lang), lang).toMatch(/^Part ?[:：]/);
      // Export All as PDF names the selected drawings, not one sheet (User Test R2 F5).
      expect(nothingToPrintInDrawingsText(lang), lang).not.toBe(nothingToPrintText(lang));
      expect(nothingToPrintInDrawingsText(lang), lang).toContain('DEFPOINTS');
    }
    expect(nothingToPrintInDrawingsText('en')).toMatch(/^Nothing in the selected drawings prints: /);
  });
});
