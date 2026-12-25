// XLINE/RAY inside a block or XREF never count in the extents (xline-i-blok-udstraekning-01), as documentBBox already
// does for the drawing's own construction lines. They still draw, pick and snap, also where the block's box is not.
import { describe, expect, it } from 'vitest';
import {
  boxSelectionCandidates,
  createBlankDocument,
  documentBBox,
  entityBBox,
  entityMatchesBox,
  getDocumentSceneIndex,
  isLargeDocumentForIndex,
  pickBestEntity,
  plotExtents,
  plotsAnything,
  resolveSnap,
  translateEntity,
  type CadDocument,
  type CadEntity,
} from './index';
import { isBBoxValid, type BBox } from '@geom/index';
import { writeDxf } from '../dxf/index';
import { exportDocumentToPdf, exportDocumentToSvg } from '../export/index';
import { constructionLineOrigins, countConstructionLines } from '../export/svgConstructionLines';
import { renderCadScene, type RenderOverlayState } from '../renderer/index';

const base = { layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, visible: true };
const line = (id: string, x1: number, y1: number, x2: number, y2: number): CadEntity =>
  ({ ...base, id, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } }) as CadEntity;
const xline = (id: string, x: number, y: number, dx = 0, dy = 1): CadEntity =>
  ({ ...base, id, type: 'xline', origin: { x, y }, dir: { x: dx, y: dy } }) as CadEntity;
const ray = (id: string, x: number, y: number, dx = 1, dy = 0): CadEntity =>
  ({ ...base, id, type: 'ray', origin: { x, y }, dir: { x: dx, y: dy } }) as CadEntity;
const insert = (id: string, blockName: string, x = 0, y = 0, extra: Record<string, unknown> = {}): CadEntity =>
  ({ ...base, id, type: 'insert', blockName, position: { x, y }, scaleX: 1, scaleY: 1, rotation: 0, ...extra }) as CadEntity;

/** BX: only a vertical XLINE at x = 5000. BM: a line from (-20,0) to (20,5) and the same XLINE. */
function makeDoc(entities: CadEntity[]): CadDocument {
  const doc = createBlankDocument('XlineBlocks', 'mm');
  doc.blocks = {
    BX: { name: 'BX', basePoint: { x: 0, y: 0 }, entities: [xline('bx', 5000, 0)] },
    BM: { name: 'BM', basePoint: { x: 0, y: 0 }, entities: [line('bl', -20, 0, 20, 5), xline('bx2', 5000, 0)] },
    BR: { name: 'BR', basePoint: { x: 0, y: 0 }, entities: [line('rl', 0, 0, 10, 10), ray('rr', 3000, 7000)] },
    // A line far away and a RAY from far outside that runs back through the drawing at y = 7.
    BP: { name: 'BP', basePoint: { x: 0, y: 0 }, entities: [line('pl', 8000, 7, 8010, 7), { ...ray('pr', 9000, 7, -1, 0), color: '#ff00ff' } as CadEntity] },
    OUTER: { name: 'OUTER', basePoint: { x: 0, y: 0 }, entities: [line('ol', 0, 0, 30, 0), insert('oi', 'BM', 100, 0)] },
  } as unknown as CadDocument['blocks'];
  doc.entities = [line('frame', -100, -60, 100, 60), ...entities];
  return doc;
}

const near = (a: BBox, b: BBox) => {
  expect(a.minX).toBeCloseTo(b.minX, 6);
  expect(a.minY).toBeCloseTo(b.minY, 6);
  expect(a.maxX).toBeCloseTo(b.maxX, 6);
  expect(a.maxY).toBeCloseTo(b.maxY, 6);
};
const FRAME: BBox = { minX: -100, minY: -60, maxX: 100, maxY: 60 };

/** Pad with tiny far-away lines so the drawing uses the scene index (more than 128 objects). */
function large(doc: CadDocument): CadDocument {
  const pad: CadEntity[] = [];
  for (let i = 0; i < 200; i++) pad.push(line(`pad${i}`, -90 + (i % 20) * 4, -50 + Math.floor(i / 20) * 4, -89 + (i % 20) * 4, -49 + Math.floor(i / 20) * 4));
  const out = { ...doc, entities: [...pad, ...doc.entities] };
  expect(isLargeDocumentForIndex(out)).toBe(true);
  return out;
}

function recordingCtx() {
  const segs: Array<[number, number, number, number]> = [];
  let last: [number, number] = [0, 0];
  const noop = () => undefined;
  const ctx = {
    save: noop, restore: noop, beginPath: noop, closePath: noop, rect: noop, clip: noop, stroke: noop, fill: noop,
    fillRect: noop, strokeRect: noop, clearRect: noop, fillText: noop, strokeText: noop, setLineDash: noop,
    translate: noop, rotate: noop, scale: noop, setTransform: noop, drawImage: noop, arc: noop, ellipse: noop,
    arcTo: noop, quadraticCurveTo: noop, bezierCurveTo: noop, roundRect: noop,
    moveTo: (x: number, y: number) => { last = [x, y]; },
    lineTo: (x: number, y: number) => { segs.push([last[0], last[1], x, y]); last = [x, y]; },
    measureText: (t: string) => ({ width: t.length * 6 }),
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    getLineDash: () => [],
    fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: 'round', lineJoin: 'round', globalAlpha: 1,
    font: '12px sans-serif', textAlign: 'left', textBaseline: 'alphabetic',
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, segs };
}

/** Screen segments drawn with the camera at `at`: does a vertical stroke cross the middle of the 1000×800 view? */
let lastSegs: Array<[number, number, number, number]> = [];
function drawsVerticalThroughCentre(doc: CadDocument, at: { x: number; y: number }): boolean {
  const { ctx, segs } = recordingCtx();
  const overlay = {
    theme: 'light', selectedIds: new Set<string>(), hoveredId: null, hoveredGrip: null, activeGrip: null,
    previewEntities: [], rubberBands: [], selectionBox: null, snap: null, cursorScreen: null, cursorWorld: null,
    basePoint: null, activeCommand: null, showCrosshair: false,
  } as unknown as RenderOverlayState;
  renderCadScene(ctx, 1000, 800, { ...doc, camera: { x: at.x, y: at.y, zoom: 1 } }, overlay);
  lastSegs = segs;
  return segs.some(([x1, y1, x2, y2]) => Math.abs(x1 - 500) < 1.5 && Math.abs(x2 - 500) < 1.5 && Math.min(y1, y2) <= 400 && Math.max(y1, y2) >= 400);
}

describe('XLINE/RAY in blocks and XREFs do not count in the extents', () => {
  it('Zoom Extents, PDF Fit and DXF EXTMIN/EXTMAX keep to the drawing (the evidence case: XLINE at x = 5000)', () => {
    const doc = makeDoc([insert('i', 'BX')]);
    near(documentBBox(doc), FRAME);
    near(plotExtents(doc)!, FRAME);
    const dxf = writeDxf(doc);
    const ext = /\$EXTMAX\r?\n\s*10\r?\n([^\r\n]+)/.exec(dxf);
    expect(Number(ext?.[1])).toBeCloseTo(100, 6);
    // SVG keeps its frame on the drawing (it did already), with the construction line trimmed to it.
    expect(exportDocumentToSvg(doc, { background: false })).toMatch(/viewBox="-1\d\d(\.\d+)? /);
  });

  it('a block with geometry and a construction line is boxed by its geometry, also scaled, turned, mirrored and nested', () => {
    near(entityBBox(insert('a', 'BM'), makeDoc([])), { minX: -20, minY: 0, maxX: 20, maxY: 5 });
    // Scale 2, mirrored in X, turned 90°: (-20,0)-(20,5) → x' = -2·y·… : (x,y) → (-2x,2y) → turn: (-2y, -2x)
    const turned = insert('b', 'BM', 1000, 0, { scaleX: -2, scaleY: 2, rotation: Math.PI / 2 });
    near(entityBBox(turned, makeDoc([])), { minX: 1000 - 10, minY: -40, maxX: 1000, maxY: 40 });
    // OUTER: a line 0..30 and BM at (100, 0): -20..20 → 80..120.
    near(entityBBox(insert('c', 'OUTER'), makeDoc([])), { minX: 0, minY: 0, maxX: 120, maxY: 5 });
    near(entityBBox(insert('r', 'BR'), makeDoc([])), { minX: 0, minY: 0, maxX: 10, maxY: 10 });
    near(documentBBox(makeDoc([turned, insert('c', 'OUTER'), insert('r', 'BR')])), { minX: -100, minY: -60, maxX: 1000, maxY: 60 });
  });

  it('an XREF with a construction line is boxed by its geometry', () => {
    const xref = {
      ...base, id: 'x', type: 'xref', name: 'X', fileName: 'x.dxf', position: { x: 10, y: 0 }, scaleX: 1, scaleY: 1,
      rotation: 0, opacity: 1, loaded: true, entities: [line('xl', 0, 0, 50, 20), xline('xx', 9000, 0)],
    } as unknown as CadEntity;
    near(entityBBox(xref, makeDoc([])), { minX: 10, minY: 0, maxX: 60, maxY: 20 });
    near(documentBBox(makeDoc([xref])), { minX: -100, minY: -60, maxX: 100, maxY: 60 });
    near(plotExtents(makeDoc([xref]))!, FRAME);
  });

  it('a clipped block counts the clipped part of its construction line (it is finite there)', () => {
    const clip = [{ x: 4990, y: -10 }, { x: 5010, y: -10 }, { x: 5010, y: 10 }, { x: 4990, y: 10 }];
    const bb = entityBBox(insert('k', 'BM', 0, 0, { clipPolygon: clip }), makeDoc([]));
    expect(isBBoxValid(bb)).toBe(true);
    expect(bb.minX).toBeGreaterThanOrEqual(4990 - 1e-6);
    expect(bb.maxX).toBeLessThanOrEqual(5010 + 1e-6);
  });

  it('a plotted drawing with a Plot-off layer (deep plot path) leaves the block’s construction line out too', () => {
    const doc = makeDoc([insert('i', 'BM')]);
    doc.layers = [...doc.layers, { ...doc.layers[0], name: 'NOPLOT', printable: false }];
    near(plotExtents(doc)!, FRAME);
  });

  it('a block of only construction lines keeps a finite box at their start points and still plots', () => {
    const doc = makeDoc([insert('i', 'BX', 7, 3)]);
    const bb = entityBBox(doc.entities[1], doc);
    near(bb, { minX: 5007, minY: 3, maxX: 5007, maxY: 3 });
    // The drawing's extents and Zoom Extents leave it out, as they do the drawing's own construction lines.
    near(documentBBox(doc), FRAME);
    const alone = { ...doc, entities: [doc.entities[1]] };
    expect(isBBoxValid(documentBBox(alone))).toBe(false);
    expect(plotsAnything(alone)).toBe(true);
    // It can still be picked, moved and deleted.
    expect(pickBestEntity(alone, { x: 5007, y: 900 }, 1)?.id).toBe('i');
    const moved = translateEntity(alone.entities[0], 10, 0);
    near(entityBBox(moved, alone), { minX: 5017, minY: 3, maxX: 5017, maxY: 3 });
  });
});

describe('the same in a large drawing (scene index): drawn, picked, snapped and box-selected where the box is not', () => {
  it('the index box of a mixed block leaves the construction line out, entityBBox matches the small path', () => {
    const small = makeDoc([insert('m', 'BM'), insert('i', 'BX', 7, 3)]);
    const doc = large(small);
    near(documentBBox(doc), FRAME);
    const idx = getDocumentSceneIndex(doc);
    near(idx.docBBox, FRAME);
    const m = doc.entities.find((e) => e.id === 'm')!;
    const i = doc.entities.find((e) => e.id === 'i')!;
    near(entityBBox(m, doc), entityBBox(m, small));
    near(entityBBox(i, doc), { minX: 5007, minY: 3, maxX: 5007, maxY: 3 });
  });

  it('picks the construction line of a block far from the block’s geometry', () => {
    const doc = large(makeDoc([insert('m', 'BM'), insert('i', 'BX', 100, 0)]));
    expect(pickBestEntity(doc, { x: 5000, y: 3000 }, 1)?.id).toBe('m');
    expect(pickBestEntity(doc, { x: 5100, y: -3000 }, 1)?.id).toBe('i');
  });

  it('draws the construction line of a block when only the line is in view (no culling by the block box)', () => {
    const doc = large(makeDoc([insert('m', 'BM')]));
    expect(drawsVerticalThroughCentre(doc, { x: 5000, y: 3000 })).toBe(true);
    const only = large(makeDoc([insert('i', 'BX', 100, 0)]));
    expect(drawsVerticalThroughCentre(only, { x: 5100, y: -3000 })).toBe(true);
    // Small drawing: drawn too.
    expect(drawsVerticalThroughCentre(makeDoc([insert('m', 'BM')]), { x: 5000, y: 3000 })).toBe(true);
  });

  it('snaps to the start point of a block’s construction line away from the block’s geometry', () => {
    for (const doc of [makeDoc([insert('m', 'BM')]), large(makeDoc([insert('m', 'BM')]))]) {
      doc.settings = { ...doc.settings, osnapEnabled: true, osnapModes: { ...doc.settings.osnapModes, endpoint: true } };
      const s = resolveSnap({ x: 5000.4, y: 0.3 }, doc, 4);
      expect(s.point.x).toBeCloseTo(5000, 6);
      expect(s.point.y).toBeCloseTo(0, 6);
    }
  });

  it('a crossing box over the construction line selects the block; a window never does', () => {
    const doc = large(makeDoc([insert('m', 'BM'), insert('i', 'BX', 100, 0), xline('top', 7000, 0)]));
    const box = { minX: 4990, minY: 2990, maxX: 5110, maxY: 3010 };
    const ids = (crossing: boolean) => {
      const out: string[] = [];
      boxSelectionCandidates(doc, box, (e) => { if (entityMatchesBox(e, box, crossing, doc)) out.push(e.id); });
      return out.sort();
    };
    expect(ids(true)).toEqual(['i', 'm']);
    expect(ids(false)).toEqual([]);
    const topBox = { minX: 6990, minY: 10, maxX: 7010, maxY: 20 };
    const top: string[] = [];
    boxSelectionCandidates(doc, topBox, (e) => { if (entityMatchesBox(e, topBox, true, doc)) top.push(e.id); });
    expect(top).toEqual(['top']);
  });
});

describe('PDF and SVG draw a block’s construction line where its box is not', () => {
  const sheet = (doc: CadDocument) => ({ ...doc.layouts[0], paperSize: 'A3', orientation: 'landscape', scale: 0, viewports: [], showTitleBlock: false, autoDarkenLightColors: false, monochrome: false }) as CadDocument['layouts'][number];
  const magentaStroke = /(^|\s)1 0 1 RG/m;

  it('PDF Fit frames the drawing and still prints the RAY of a block whose box and start lie far outside the sheet', () => {
    // BP: a line at x = 8000 on a Plot-off layer, and a magenta RAY from (9000, 7) to the left, through the drawing.
    const doc = makeDoc([insert('p', 'BP')]);
    doc.layers = [...doc.layers, { ...doc.layers[0], name: 'NOPLOT', printable: false }];
    doc.blocks.BP = { ...doc.blocks.BP, entities: [{ ...doc.blocks.BP.entities[0], layer: 'NOPLOT' }, doc.blocks.BP.entities[1]] };
    near(plotExtents(doc)!, FRAME);
    const raw = new TextDecoder('latin1').decode(exportDocumentToPdf(doc, sheet(doc)));
    expect(raw).toMatch(magentaStroke);
  });

  it('SVG of a drawing with only a block of construction lines frames their start point', () => {
    const alone = makeDoc([insert('i', 'BX', 7, 3)]);
    alone.entities = [alone.entities[1]];
    const svg = exportDocumentToSvg(alone, { background: false });
    const vb = /viewBox="([-\d.]+) ([-\d.]+) ([\d.]+) ([\d.]+)"/.exec(svg)!;
    const minX = Number(vb[1]);
    const w = Number(vb[3]);
    expect(minX).toBeLessThan(5007);
    expect(minX + w).toBeGreaterThan(5007);
  });

  it('a large drawing picks an XREF by its construction line, far from its geometry', () => {
    const xref = {
      ...base, id: 'xr', type: 'xref', name: 'X', fileName: 'x.dxf', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1,
      rotation: 0, opacity: 1, loaded: true, entities: [line('xl', 0, 0, 5, 5), xline('xx', 6000, 0)],
    } as unknown as CadEntity;
    const doc = large(makeDoc([xref]));
    expect(pickBestEntity(doc, { x: 6000, y: -4000 }, 1)?.id).toBe('xr');
    expect(pickBestEntity(doc, { x: 6050, y: -4000 }, 1)).toBeNull();
    expect(drawsVerticalThroughCentre(doc, { x: 6000, y: -4000 })).toBe(true);
  });
});

describe('an XREF construction line on a layer frozen in the XREF (xbind-lagfarver-02)', () => {
  // The host has its own layer A, on. The XREF's own layer A is frozen: its XLINE must follow the XREF's layer.
  const makeXrefDoc = (frozenInXref: boolean, withGeometry = true, at = 6001.3): CadDocument => {
    const doc = makeDoc([]);
    doc.layers = [...doc.layers, { ...doc.layers[0], name: 'A', color: '#ff0000', visible: true, frozen: false }];
    const xref = {
      ...base, id: 'xr', type: 'xref', name: 'X', fileName: 'x.dxf', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1,
      rotation: 0, opacity: 1, loaded: true,
      layers: [{ ...doc.layers[0], name: 'A', color: '#00ff00', visible: true, frozen: frozenInXref }],
      entities: [...(withGeometry ? [line('xl', 0, 0, 5, 5)] : []), { ...xline('xx', at, 0), layer: 'A' } as CadEntity],
    } as unknown as CadEntity;
    doc.entities = [...doc.entities, xref];
    return doc;
  };
  const snapsToStart = (doc: CadDocument) => {
    const d = { ...doc, settings: { ...doc.settings, osnapEnabled: true, osnapModes: { ...doc.settings.osnapModes, endpoint: true } } };
    const s = resolveSnap({ x: 6001.7, y: 0.3 }, d, 4);
    return Math.abs(s.point.x - 6001.3) < 1e-6 && Math.abs(s.point.y) < 1e-6;
  };
  /** Vertical strokes through the view centre, beyond those of the same drawing without the XREF (the background). */
  const extraCentreStrokes = (doc: CadDocument) => {
    const count = (d: CadDocument) => {
      drawsVerticalThroughCentre(d, { x: 6001.3, y: -4000 });
      return lastSegs.filter(([x1, y1, x2, y2]) => Math.abs(x1 - 500) < 1.5 && Math.abs(x2 - 500) < 1.5 && Math.min(y1, y2) <= 400 && Math.max(y1, y2) >= 400).length;
    };
    return count(doc) - count({ ...doc, entities: doc.entities.filter((e) => e.type !== 'xref') });
  };
  const crossingIds = (doc: CadDocument) => {
    const box = { minX: 5991, minY: 2990, maxX: 6011, maxY: 3010 };
    const out: string[] = [];
    boxSelectionCandidates(doc, box, (e) => { if (entityMatchesBox(e, box, true, doc)) out.push(e.id); });
    return out;
  };

  it('is not drawn, picked, box-selected or snapped, though the host layer A is on', () => {
    for (const doc of [makeXrefDoc(true), large(makeXrefDoc(true))]) {
      expect(extraCentreStrokes(doc)).toBe(0);
      expect(pickBestEntity(doc, { x: 6001.3, y: -4000 }, 1)).toBeNull();
      expect(crossingIds(doc)).toEqual([]);
      expect(snapsToStart(doc)).toBe(false);
    }
  });

  it('does not count in the extents, the plot or the SVG', () => {
    const doc = makeXrefDoc(true);
    near(documentBBox(doc), FRAME);
    near(plotExtents(doc)!, FRAME);
    const only = makeXrefDoc(true, false);
    only.entities = [only.entities[only.entities.length - 1]];
    expect(plotsAnything(only)).toBe(false);
    expect(countConstructionLines(only)).toBe(0);
    expect(constructionLineOrigins(only)).toBeNull();
    expect(exportDocumentToSvg(makeXrefDoc(true, true, 50), { background: false })).not.toMatch(/#00ff00/i);
  });

  it('control: the same line on the XREF’s layer A that is on is drawn, picked, snapped and counted', () => {
    for (const doc of [makeXrefDoc(false), large(makeXrefDoc(false))]) {
      expect(extraCentreStrokes(doc)).toBeGreaterThan(0);
      expect(pickBestEntity(doc, { x: 6001.3, y: -4000 }, 1)?.id).toBe('xr');
      expect(crossingIds(doc)).toEqual(['xr']);
      expect(snapsToStart(doc)).toBe(true);
    }
    const only = makeXrefDoc(false, false);
    only.entities = [only.entities[only.entities.length - 1]];
    expect(plotsAnything(only)).toBe(true);
    expect(countConstructionLines(only)).toBe(1);
    expect(constructionLineOrigins(only)).not.toBeNull();
    expect(exportDocumentToSvg(makeXrefDoc(false, true, 50), { background: false })).toMatch(/#00ff00/i);
  });
});
