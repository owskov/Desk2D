// zoom-xref-skjult-02: Zoom Extents (and every other "extents" consumer) follows what is drawn. A layer that is off or
// frozen inside an XREF never counts, also in a large drawing (> 128 objects), where the scene index has a fast path
// built without layer visibility, and also for an XREF inside an XREF, inside a block, rotated, scaled or clipped.
import { describe, expect, it } from 'vitest';
import {
  boxSelectionCandidates,
  clearDocumentSceneIndexCache,
  createBlankDocument,
  documentBBox,
  entityBBox,
  entityExtentsBBox,
  entityMatchesBox,
  getDocumentSceneIndex,
  isLargeDocumentForIndex,
  makeBaseProps,
  plotExtents,
  resolveSnap,
  saveBlockEditorSession,
  setXrefLayerOverride,
  type CadDocument,
  type CadEntity,
  type Layer,
  type XrefEntity,
} from './index';
import type { BBox } from '@geom/index';
import { writeDxf } from '../dxf/writer';
import { svgDrawingBBox } from '../export/svgConstructionLines';
import { viewportFitBox } from '../renderer/canvasRenderer';
import { expectGrowth } from '../../test-support/growth';

/** Host lines on layer 0, a grid from (0,0) to (299, 3*rows). */
function host(n: number): CadDocument {
  const doc = createBlankDocument();
  for (let i = 0; i < n; i++) {
    const x = (i % 100) * 3;
    const y = Math.floor(i / 100) * 3;
    doc.entities.push({ ...makeBaseProps(doc), id: `h${i}`, type: 'line', layer: '0', p1: { x, y }, p2: { x: x + 2, y } } as CadEntity);
  }
  return doc;
}

function layer(doc: CadDocument, name: string, patch: Partial<Layer> = {}): Layer {
  const { handle: _h, ...base } = doc.layers[0];
  return { ...base, name, visible: true, frozen: false, locked: false, printable: true, ...patch };
}

/**
 * An XREF with its own layers: XR_VIS (on) has a line from local (0,0) to (10,0); XR_HIDE (off) a line at (9000,9000);
 * XR_FRZ (frozen) a circle at (-9000,-9000). All host layers stay on.
 */
function xref(doc: CadDocument, patch: Partial<XrefEntity> = {}, id = 'xr'): XrefEntity {
  return {
    ...makeBaseProps(doc),
    id,
    type: 'xref',
    layer: '0',
    name: 'XR',
    fileName: 'xr.dxf',
    position: { x: 1000, y: 0 },
    scaleX: 1,
    scaleY: 1,
    rotation: 0,
    loaded: true,
    opacity: 0.7,
    layers: [layer(doc, 'XR_VIS'), layer(doc, 'XR_HIDE', { visible: false }), layer(doc, 'XR_FRZ', { frozen: true })],
    entities: [
      { ...makeBaseProps(doc), id: `${id}_vis`, type: 'line', layer: 'XR_VIS', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } } as CadEntity,
      { ...makeBaseProps(doc), id: `${id}_hide`, type: 'line', layer: 'XR_HIDE', p1: { x: 9000, y: 9000 }, p2: { x: 9010, y: 9000 } } as CadEntity,
      { ...makeBaseProps(doc), id: `${id}_frz`, type: 'circle', layer: 'XR_FRZ', center: { x: -9000, y: -9000 }, radius: 5 } as CadEntity,
    ],
    ...patch,
  } as XrefEntity;
}

function expectBox(bb: BBox | null, want: BBox): void {
  expect(bb).not.toBeNull();
  expect(bb!.minX).toBeCloseTo(want.minX, 6);
  expect(bb!.minY).toBeCloseTo(want.minY, 6);
  expect(bb!.maxX).toBeCloseTo(want.maxX, 6);
  expect(bb!.maxY).toBeCloseTo(want.maxY, 6);
}

/** 1,200 host objects: a large drawing, every host layer on. Host extents (0,0)-(299,33). */
const N = 1200;
const HOST: BBox = { minX: 0, minY: 0, maxX: 299, maxY: 33 };
const union = (a: BBox, b: BBox): BBox => ({
  minX: Math.min(a.minX, b.minX),
  minY: Math.min(a.minY, b.minY),
  maxX: Math.max(a.maxX, b.maxX),
  maxY: Math.max(a.maxY, b.maxY),
});

describe('zoom-xref-skjult-02: extents leave out off and frozen layers inside an XREF', () => {
  for (const n of [N, 20]) {
    const size = n === N ? 'large drawing (scene index)' : 'small drawing';
    it(`${size}: a top-level XREF counts only its visible layers`, () => {
      clearDocumentSceneIndexCache();
      const doc = host(n);
      doc.entities.push(xref(doc));
      expect(isLargeDocumentForIndex(doc)).toBe(n === N);
      const hostBox: BBox = n === N ? HOST : { minX: 0, minY: 0, maxX: 59, maxY: 0 };
      const want = union(hostBox, { minX: 1000, minY: 0, maxX: 1010, maxY: 0 });
      expectBox(documentBBox(doc), want);
      expectBox(svgDrawingBBox(doc), want);
      expectBox(plotExtents(doc), want);
      expectBox(entityBBox(doc.entities[doc.entities.length - 1], doc), { minX: 1000, minY: 0, maxX: 1010, maxY: 0 });
    });
  }

  it('an XREF layer override that turns a layer off counts like an off layer', () => {
    clearDocumentSceneIndexCache();
    const doc = host(N);
    const x = xref(doc);
    doc.entities.push({ ...x, layers: x.layers!.map((l) => ({ ...l, visible: true, frozen: false })), layerOverrides: { XR_HIDE: { visible: false }, XR_FRZ: { visible: false } } });
    expectBox(documentBBox(doc), union(HOST, { minX: 1000, minY: 0, maxX: 1010, maxY: 0 }));
  });

  it('an XREF without its own layer table: an override on the host layer of that name still hides it', () => {
    clearDocumentSceneIndexCache();
    const doc = host(N);
    doc.layers.push(layer(doc, 'XR_VIS'), layer(doc, 'XR_HIDE'), layer(doc, 'XR_FRZ'));
    const x = xref(doc);
    delete x.layers;
    doc.entities.push({ ...x, layerOverrides: { XR_HIDE: { visible: false }, XR_FRZ: { visible: false } } });
    expectBox(documentBBox(doc), union(HOST, { minX: 1000, minY: 0, maxX: 1010, maxY: 0 }));
  });

  it('a rotated and scaled XREF counts only its visible layers', () => {
    clearDocumentSceneIndexCache();
    const doc = host(N);
    doc.entities.push(xref(doc, { rotation: Math.PI / 2, scaleX: 2, scaleY: 2 }));
    // The visible line (0,0)-(10,0) scaled by 2 and turned 90 degrees: (1000,0)-(1000,20).
    expectBox(documentBBox(doc), union(HOST, { minX: 1000, minY: 0, maxX: 1000, maxY: 20 }));
  });

  it('a clipped XREF (XCLIP) counts its clip boundary, never the hidden content outside it', () => {
    clearDocumentSceneIndexCache();
    const doc = host(N);
    const clip = [{ x: 995, y: -5 }, { x: 1020, y: -5 }, { x: 1020, y: 5 }, { x: 995, y: 5 }];
    doc.entities.push(xref(doc, { clipPolygon: clip }));
    expectBox(documentBBox(doc), union(HOST, { minX: 995, minY: -5, maxX: 1020, maxY: 5 }));
  });

  it('an XREF inside an XREF: the nested one counts only its visible layers', () => {
    clearDocumentSceneIndexCache();
    const doc = host(N);
    const inner = xref(doc, { position: { x: 100, y: 0 } }, 'inner');
    const outer = xref(doc, { position: { x: 1000, y: 0 }, entities: [...xref(doc).entities.filter((e) => e.layer === 'XR_VIS'), inner] }, 'outer');
    doc.entities.push(outer);
    // Outer visible line (1000..1010, 0) and the inner visible line at outer + (100..110, 0).
    expectBox(documentBBox(doc), union(HOST, { minX: 1000, minY: 0, maxX: 1110, maxY: 0 }));
  });

  it('an XREF inside a block: Zoom Extents, the block box and the plot extents count only its visible layers', () => {
    clearDocumentSceneIndexCache();
    const doc = host(N);
    doc.blocks.WITH_XR = { name: 'WITH_XR', basePoint: { x: 0, y: 0 }, entities: [xref(doc, { position: { x: 0, y: 0 } }, 'bx')] };
    const ins = { ...makeBaseProps(doc), id: 'ins', type: 'insert', layer: '0', blockName: 'WITH_XR', position: { x: 2000, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity;
    doc.entities.push(ins);
    const insBox: BBox = { minX: 2000, minY: 0, maxX: 2010, maxY: 0 };
    expectBox(entityBBox(ins, doc), insBox);
    expectBox(entityExtentsBBox(ins, doc), insBox);
    expectBox(documentBBox(doc), union(HOST, insBox));
    expectBox(plotExtents(doc), union(HOST, insBox));
  });

  it('turning an XREF layer on and off again shows at once: no old extents stay in the index', () => {
    clearDocumentSceneIndexCache();
    const doc = host(N);
    doc.entities.push(xref(doc));
    const hidden = union(HOST, { minX: 1000, minY: 0, maxX: 1010, maxY: 0 });
    expectBox(documentBBox(doc), hidden);
    // Turn XR_HIDE on (XR_FRZ stays frozen: an override cannot thaw it).
    const on = setXrefLayerOverride(doc, 'xr', 'XR_HIDE', { visible: true });
    expectBox(documentBBox(on), { minX: 0, minY: 0, maxX: 10010, maxY: 9000 });
    const off = setXrefLayerOverride(on, 'xr', 'XR_HIDE', { visible: false });
    expectBox(documentBBox(off), hidden);
    const onAgain = setXrefLayerOverride(off, 'xr', 'XR_HIDE', null);
    expectBox(documentBBox(onAgain), hidden);
    // Thaw XR_FRZ in the XREF's own table: the circle at (1000-9000, -9000) counts from now on.
    const thawed: CadDocument = {
      ...doc,
      entities: doc.entities.map((e) => (e.id === 'xr' && e.type === 'xref' ? { ...e, layers: e.layers!.map((l) => ({ ...l, frozen: false })) } : e)),
    };
    expectBox(documentBBox(thawed), { minX: -8005, minY: -9005, maxX: 1010, maxY: 33 });
    // Back to the first drawing: the same result as before, also from the cached index.
    expectBox(documentBBox(doc), hidden);
    // A host layer change on top (hidden host layer path) keeps the XREF layers out as well.
    const hostOff: CadDocument = { ...doc, layers: [...doc.layers, layer(doc, 'UNUSED', { visible: false })] };
    expectBox(documentBBox(hostOff), hidden);
  });

  it('OSNAP still never snaps to the hidden XREF layer and still snaps to the visible one', () => {
    clearDocumentSceneIndexCache();
    const doc = host(N);
    doc.entities.push(xref(doc));
    doc.settings.osnapModes = { ...doc.settings.osnapModes, endpoint: true, center: true };
    expect(resolveSnap({ x: 10000, y: 9000 }, doc, 1, null).kind).toBeNull();
    expect(resolveSnap({ x: 1010.2, y: 0 }, doc, 1, null).kind).toBe('endpoint');
  });

  it('Window selection picks an XREF (also one in a block) around its visible part, as in a small drawing', () => {
    for (const n of [N, 20]) {
      clearDocumentSceneIndexCache();
      const doc = host(n);
      doc.entities.push(xref(doc));
      doc.blocks.WITH_XR = { name: 'WITH_XR', basePoint: { x: 0, y: 0 }, entities: [xref(doc, { position: { x: 0, y: 0 } }, 'bx')] };
      doc.entities.push({ ...makeBaseProps(doc), id: 'ins', type: 'insert', layer: '0', blockName: 'WITH_XR', position: { x: 2000, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity);
      const windowHits = (box: BBox) => {
        const ids: string[] = [];
        boxSelectionCandidates(doc, box, (e, pre) => {
          if (entityMatchesBox(e, box, false, doc, 0, pre)) ids.push(e.id);
        });
        return ids;
      };
      expect(windowHits({ minX: 990, minY: -5, maxX: 1020, maxY: 5 })).toEqual(['xr']);
      expect(windowHits({ minX: 1990, minY: -5, maxX: 2020, maxY: 5 })).toEqual(['ins']);
    }
  });

  it('a paper viewport that fits the model refits at once when a layer is turned off or an XREF layer on', () => {
    clearDocumentSceneIndexCache();
    const doc = host(N);
    doc.layers.push(layer(doc, 'FAR'));
    doc.entities.push({ ...makeBaseProps(doc), id: 'far', type: 'line', layer: 'FAR', p1: { x: 5000, y: 0 }, p2: { x: 5001, y: 0 } } as CadEntity);
    doc.entities.push(xref(doc));
    expect(viewportFitBox(doc, []).size.width).toBeCloseTo(5001, 6);
    const farOff: CadDocument = { ...doc, layers: doc.layers.map((l) => (l.name === 'FAR' ? { ...l, visible: false } : l)) };
    // Without FAR: host (0..299) and the XREF's visible line (1000..1010); never its hidden line at 10000.
    expect(viewportFitBox(farOff, []).size.width).toBeCloseTo(1010, 6);
    expect(viewportFitBox(doc, []).size.width).toBeCloseTo(5001, 6);
    const xrOn = setXrefLayerOverride(farOff, 'xr', 'XR_HIDE', { visible: true });
    expect(viewportFitBox(xrOn, []).size.width).toBeCloseTo(10010, 6);
  });

  it('large drawing with hidden/frozen host layers and mixed-case layer names counts only visible entities', () => {
    clearDocumentSceneIndexCache();
    const doc = host(N);
    doc.layers.push(
      layer(doc, 'VIS_A', { visible: true, frozen: false }),
      layer(doc, 'HIDE_B', { visible: false, frozen: false }),
      layer(doc, 'FRZ_C', { visible: true, frozen: true }),
    );
    doc.entities.push(
      { ...makeBaseProps(doc), id: 'vis_mixed', type: 'line', layer: 'vis_a', p1: { x: 400, y: 0 }, p2: { x: 410, y: 0 } } as CadEntity,
      { ...makeBaseProps(doc), id: 'hide_exact', type: 'line', layer: 'HIDE_B', p1: { x: 8000, y: 0 }, p2: { x: 8010, y: 0 } } as CadEntity,
      { ...makeBaseProps(doc), id: 'hide_mixed', type: 'line', layer: 'hide_b', p1: { x: 8500, y: 0 }, p2: { x: 8510, y: 0 } } as CadEntity,
      { ...makeBaseProps(doc), id: 'frz_exact', type: 'line', layer: 'FRZ_C', p1: { x: -8000, y: 0 }, p2: { x: -8010, y: 0 } } as CadEntity,
      { ...makeBaseProps(doc), id: 'ent_hidden', type: 'line', layer: 'VIS_A', visible: false, p1: { x: 9500, y: 0 }, p2: { x: 9510, y: 0 } } as CadEntity,
      xref(doc),
    );
    expectBox(documentBBox(doc), union(union(HOST, { minX: 400, minY: 0, maxX: 410, maxY: 0 }), { minX: 1000, minY: 0, maxX: 1010, maxY: 0 }));
  });

  it('a block inside an XREF on a layer turned on later is found by ZE, box selection, SVG and DXF extents (>128 objects)', () => {
    clearDocumentSceneIndexCache();
    const doc = host(N);
    doc.layers.push(layer(doc, 'LATER_ON', { visible: false }));
    doc.blocks.FAR_BLK = {
      name: 'FAR_BLK',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...makeBaseProps(doc), id: 'fb_line', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 50, y: 20 } } as CadEntity,
      ],
    };
    doc.blocks.INNER_HIDE_BLK = {
      name: 'INNER_HIDE_BLK',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...makeBaseProps(doc), id: 'ih_line', type: 'line', layer: 'LATER_ON', p1: { x: 0, y: 0 }, p2: { x: 40, y: 10 } } as CadEntity,
      ],
    };
    const xrBlk: XrefEntity = {
      ...makeBaseProps(doc),
      id: 'xr_blk',
      type: 'xref',
      layer: '0',
      name: 'XR_BLK',
      fileName: 'xr_blk.dxf',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      loaded: true,
      opacity: 0.7,
      entities: [
        { ...makeBaseProps(doc), id: 'xr_ins1', type: 'insert', layer: 'LATER_ON', blockName: 'FAR_BLK', position: { x: 2500, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity,
        { ...makeBaseProps(doc), id: 'xr_ins2', type: 'insert', layer: '0', blockName: 'INNER_HIDE_BLK', position: { x: 0, y: 1800 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity,
      ],
    } as XrefEntity;
    doc.entities.push(xrBlk);
    expect(isLargeDocumentForIndex(doc)).toBe(true);

    // Index built while LATER_ON is OFF: both blocks in the XREF are excluded.
    expectBox(documentBBox(doc), HOST);
    expectBox(svgDrawingBBox(doc), HOST);

    // Turn LATER_ON on (same doc.entities and doc.blocks -> scene index is reused!).
    const turnedOn: CadDocument = {
      ...doc,
      layers: doc.layers.map((l) => (l.name === 'LATER_ON' ? { ...l, visible: true } : l)),
    };
    expect(turnedOn.entities).toBe(doc.entities);
    expect(turnedOn.blocks).toBe(doc.blocks);

    const expectedOn: BBox = { minX: 0, minY: 0, maxX: 2550, maxY: 1810 };
    expectBox(documentBBox(turnedOn), expectedOn);
    expectBox(svgDrawingBBox(turnedOn), expectedOn);

    // DXF $EXTMAX reflects the now-visible block inside the XREF.
    const dxf = writeDxf(turnedOn);
    const extMaxMatch = /\$EXTMAX\r?\n\s*10\r?\n([^\r\n]+)\r?\n\s*20\r?\n([^\r\n]+)/.exec(dxf);
    expect(extMaxMatch).not.toBeNull();
    expect(Number(extMaxMatch![1])).toBeCloseTo(2550, 3);
    expect(Number(extMaxMatch![2])).toBeCloseTo(1810, 3);

    // Window and Crossing selection find the XREF at the newly visible block!
    const pick = (box: BBox, crossing: boolean) => {
      const ids: string[] = [];
      boxSelectionCandidates(turnedOn, box, (e, pre) => {
        if (entityMatchesBox(e, box, crossing, turnedOn, 0, pre)) ids.push(e.id);
      });
      return ids;
    };
    expect(pick({ minX: -10, minY: -10, maxX: 2600, maxY: 1900 }, false)).toContain('xr_blk');
    expect(pick({ minX: 2495, minY: -5, maxX: 2555, maxY: 25 }, true)).toContain('xr_blk');
    expect(pick({ minX: -5, minY: 1795, maxX: 45, maxY: 1815 }, true)).toContain('xr_blk');

    // Editing the block with BSAVE updates extents even when doc.entities is unchanged.
    const expanded = saveBlockEditorSession(
      turnedOn,
      'FAR_BLK',
      [{ ...makeBaseProps(turnedOn), id: 'fb_line', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 1500, y: 20 } } as CadEntity],
      { x: 0, y: 0 },
      turnedOn.layers,
      turnedOn.blocks,
    );
    expect(expanded.entities).toBe(turnedOn.entities);
    expectBox(documentBBox(expanded), { minX: 0, minY: 0, maxX: 4000, maxY: 1810 });
  });

  it('a block inside an XREF inside a host block on a layer turned on later is found in a large drawing', () => {
    clearDocumentSceneIndexCache();
    const doc = host(N);
    doc.layers.push(layer(doc, 'LATER_NESTED', { visible: false }));
    doc.blocks.LEAF_B = {
      name: 'LEAF_B',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...makeBaseProps(doc), id: 'lb1', type: 'line', layer: 'LATER_NESTED', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } } as CadEntity],
    };
    doc.blocks.WRAP_XR = {
      name: 'WRAP_XR',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...makeBaseProps(doc),
          id: 'inner_xr',
          type: 'xref',
          layer: '0',
          name: 'INNER_XR',
          fileName: 'inner.dxf',
          position: { x: 3000, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          loaded: true,
          opacity: 0.7,
          entities: [
            { ...makeBaseProps(doc), id: 'inner_ins', type: 'insert', layer: '0', blockName: 'LEAF_B', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity,
          ],
        } as XrefEntity,
      ],
    };
    doc.entities.push({ ...makeBaseProps(doc), id: 'top_ins', type: 'insert', layer: '0', blockName: 'WRAP_XR', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 } as CadEntity);

    expectBox(documentBBox(doc), HOST);
    const on: CadDocument = { ...doc, layers: doc.layers.map((l) => (l.name === 'LATER_NESTED' ? { ...l, visible: true } : l)) };
    expectBox(documentBBox(on), { minX: 0, minY: 0, maxX: 3100, maxY: 33 });
  });

  it('Zoom Extents of a large drawing with a hidden XREF layer stays linear in the number of objects', () => {
    const make = (n: number): CadDocument => {
      const doc = host(n);
      doc.entities.push(xref(doc));
      getDocumentSceneIndex(doc);
      return doc;
    };
    // 5k -> 20k keeps both inputs inside L2/L3 cache even under concurrent build/test load (80k spills L3 to DRAM
    // under load and pushes linear O(n) scans above 8x), while growth.ts scales the timer floor by 1/reps so linear
    // stays ~4x and quadratic reliably exceeds 8x.
    const small = make(5000);
    const big = make(20000);
    expectGrowth({
      label: 'documentBBox with a hidden XREF layer (5k -> 20k)',
      sizes: [5000, 20000],
      prepare: (n) => {
        const d = n === 5000 ? small : big;
        // A new layer list each run: Zoom Extents after a layer change, so the result cache never hits.
        return { ...d, layers: d.layers.map((l) => ({ ...l })) };
      },
      measure: (d) => {
        const idx = getDocumentSceneIndex(d);
        idx.visibleDocBBoxCache?.clear();
        return documentBBox(d);
      },
      check: (bb) => expect(bb.maxX).toBeCloseTo(1010, 6),
    });
  });
});
