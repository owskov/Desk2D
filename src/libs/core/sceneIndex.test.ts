import { describe, expect, it } from 'vitest';
import {
  CadDocument,
  createBlankDocument,
  documentBBox,
  entityBBox,
  FlatBvh2D,
  getDocumentSceneIndex,
  getEntityById,
  isHeavyAutosaveDoc,
  isLargeDocumentForIndex,
  makeBaseProps,
  MAX_BLOCK_RECURSION_DEPTH,
  pickBestEntity,
  resolveInsertEntities,
  resolveSnap,
} from './index';
import { renderCadOverlay, renderCadScene, RenderOverlayState } from '../renderer/index';
import { expectGrowth } from '../../test-support/growth';

function makeMockCanvasCtx() {
  const calls: Record<string, number> = {};
  const bump = (k: string) => {
    calls[k] = (calls[k] ?? 0) + 1;
  };
  const ctx = {
    save: () => bump('save'),
    restore: () => bump('restore'),
    beginPath: () => bump('beginPath'),
    closePath: () => bump('closePath'),
    moveTo: () => bump('moveTo'),
    lineTo: () => bump('lineTo'),
    arc: () => bump('arc'),
    ellipse: () => bump('ellipse'),
    rect: () => bump('rect'),
    clip: () => bump('clip'),
    stroke: () => bump('stroke'),
    fill: () => bump('fill'),
    fillRect: () => bump('fillRect'),
    strokeRect: () => bump('strokeRect'),
    clearRect: () => bump('clearRect'),
    fillText: () => bump('fillText'),
    strokeText: () => bump('strokeText'),
    measureText: (t: string) => ({ width: t.length * 6 }),
    setLineDash: () => bump('setLineDash'),
    translate: () => bump('translate'),
    rotate: () => bump('rotate'),
    scale: () => bump('scale'),
    setTransform: () => bump('setTransform'),
    drawImage: () => bump('drawImage'),
    createLinearGradient: () => ({ addColorStop: () => undefined }),
    createRadialGradient: () => ({ addColorStop: () => undefined }),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'round',
    lineJoin: 'round',
    globalAlpha: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, calls };
}

describe('FlatBvh2D & DocumentSceneIndex performance engine', () => {
  it('queries exact intersecting items across 2,000 boxes', () => {
    const ids: number[] = [];
    const bounds = new Float64Array(2000 * 4);
    for (let i = 0; i < 2000; i++) {
      ids.push(i);
      const gx = (i % 50) * 100;
      const gy = Math.floor(i / 50) * 100;
      const o = i * 4;
      bounds[o] = gx;
      bounds[o + 1] = gy;
      bounds[o + 2] = gx + 40;
      bounds[o + 3] = gy + 40;
    }
    const bvh = new FlatBvh2D(ids, bounds);
    expect(bvh.count).toBe(2000);

    const hits = bvh.query(210, 310, 350, 450).sort((a, b) => a - b);
    const brute: number[] = [];
    for (let i = 0; i < 2000; i++) {
      const o = i * 4;
      if (bounds[o + 2] >= 210 && bounds[o] <= 350 && bounds[o + 3] >= 310 && bounds[o + 1] <= 450) brute.push(i);
    }
    expect(hits).toEqual(brute);
    expect(hits.length).toBeGreaterThan(0);

    // Empty BVH stays safe
    const empty = new FlatBvh2D([], new Float64Array(0));
    expect(empty.query(0, 0, 100, 100)).toEqual([]);
  });

  it('preserves exact topmost hit-test and OSNAP semantics on large indexed drawings with blocks', () => {
    const doc = createBlankDocument('LargeIndexedTest', 'mm');
    // Define a block with a square + circle
    doc.blocks.PART_A = {
      name: 'PART_A',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...makeBaseProps(doc), id: 'blk_l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 50, y: 0 } },
        { ...makeBaseProps(doc), id: 'blk_c1', type: 'circle', center: { x: 25, y: 25 }, radius: 10 },
      ],
    };

    // Add 300 lines + 20 block inserts so isLargeDocumentForIndex(doc) is true
    for (let i = 0; i < 300; i++) {
      const y = i * 20;
      doc.entities.push({
        ...makeBaseProps(doc),
        id: `ln_${i}`,
        type: 'line',
        p1: { x: 0, y },
        p2: { x: 100, y },
      });
    }
    // Two coincident overlapping lines at y = 500 — topmost (last in doc.entities) must win!
    doc.entities.push({
      ...makeBaseProps(doc),
      id: 'overlap_bottom',
      type: 'line',
      p1: { x: 500, y: 500 },
      p2: { x: 600, y: 500 },
    });
    doc.entities.push({
      ...makeBaseProps(doc),
      id: 'overlap_top',
      type: 'line',
      p1: { x: 500, y: 500 },
      p2: { x: 600, y: 500 },
    });
    for (let j = 0; j < 20; j++) {
      doc.entities.push({
        ...makeBaseProps(doc),
        id: `ins_${j}`,
        type: 'insert',
        blockName: 'PART_A',
        position: { x: 1000 + j * 100, y: 1000 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
      });
    }

    expect(isLargeDocumentForIndex(doc)).toBe(true);
    const idx1 = getDocumentSceneIndex(doc);
    const idx2 = getDocumentSceneIndex(doc);
    expect(idx1).toBe(idx2); // WeakMap cache hit

    // Topmost entity wins exact tie-break
    const hitOverlap = pickBestEntity(doc, { x: 550, y: 500 }, 5);
    expect(hitOverlap?.id).toBe('overlap_top');

    // Picking inside a compiled block insert returns the insert entity
    const hitIns = pickBestEntity(doc, { x: 1225, y: 1000 }, 4);
    expect(hitIns?.id).toBe('ins_2');

    // Endpoint snap on compiled block insert geometry
    const endSnap = resolveSnap({ x: 1251, y: 1001 }, doc, 1, null);
    expect(endSnap.kind).toBe('endpoint');
    expect(endSnap.point.x).toBeCloseTo(1250, 5);
    expect(endSnap.point.y).toBeCloseTo(1000, 5);

    // Center snap on compiled block circle
    const cenSnap = resolveSnap({ x: 1226, y: 1025 }, doc, 1, null);
    expect(cenSnap.kind).toBe('center');
    expect(cenSnap.point.x).toBeCloseTo(1225, 5);
    expect(cenSnap.point.y).toBeCloseTo(1025, 5);

    // Insertion snap (INS) on block insertion point
    doc.settings.osnapModes = {
      ...doc.settings.osnapModes,
      endpoint: false,
      midpoint: false,
      center: false,
      node: false,
      nearest: false,
      insertion: true,
    };
    const insSnap = resolveSnap({ x: 1301, y: 1001 }, doc, 1, null);
    expect(insSnap.kind).toBe('insertion');
    expect(insSnap.point.x).toBeCloseTo(1300, 5);
    expect(insSnap.point.y).toBeCloseTo(1000, 5);
  });

  it('supports deeply nested blocks beyond old depth 8 cap (up to MAX_BLOCK_RECURSION_DEPTH = 32)', () => {
    expect(MAX_BLOCK_RECURSION_DEPTH).toBeGreaterThanOrEqual(32);
    const doc = createBlankDocument('DeepBlocks', 'mm');
    // Chain of 12 nested blocks: B_0 -> B_1 -> ... -> B_11 -> leaf line at (100, 0)-(120, 0)
    doc.blocks.B_11 = {
      name: 'B_11',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...makeBaseProps(doc), id: 'deep_leaf', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 120, y: 0 } },
      ],
    };
    for (let d = 10; d >= 0; d--) {
      doc.blocks[`B_${d}`] = {
        name: `B_${d}`,
        basePoint: { x: 0, y: 0 },
        entities: [
          {
            ...makeBaseProps(doc),
            id: `nested_${d}`,
            type: 'insert',
            blockName: `B_${d + 1}`,
            position: { x: 10, y: 0 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
          },
        ],
      };
    }
    const rootInsert = {
      ...makeBaseProps(doc),
      id: 'root_ins',
      type: 'insert' as const,
      blockName: 'B_0',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    };
    doc.entities.push(rootInsert);

    // 11 translations of +10 in X plus [100, 120] => [210, 230]
    const resolved = resolveInsertEntities(rootInsert, doc);
    expect(resolved.length).toBe(1);
    const bb = entityBBox(rootInsert, doc);
    expect(bb.minX).toBeCloseTo(210, 4);
    expect(bb.maxX).toBeCloseTo(230, 4);
    const docBb = documentBBox(doc);
    expect(docBb.minX).toBeCloseTo(210, 4);
    expect(docBb.maxX).toBeCloseTo(230, 4);

    // Picking the deeply nested leaf succeeds
    expect(pickBestEntity(doc, { x: 220, y: 0 }, 3)?.id).toBe('root_ins');
  });

  it('batches strokes and culls off-screen geometry in renderCadScene + renderCadOverlay', () => {
    const doc = createBlankDocument('RenderBatchTest', 'mm');
    // 500 identical-style lines: 50 visible near origin, 450 far offscreen at x = 50000
    for (let i = 0; i < 50; i++) {
      doc.entities.push({
        ...makeBaseProps(doc),
        id: `vis_${i}`,
        type: 'line',
        p1: { x: -50, y: i * 2 },
        p2: { x: 50, y: i * 2 },
      });
    }
    for (let i = 0; i < 450; i++) {
      doc.entities.push({
        ...makeBaseProps(doc),
        id: `off_${i}`,
        type: 'line',
        p1: { x: 50000, y: i * 2 },
        p2: { x: 50100, y: i * 2 },
      });
    }
    doc.camera = { x: 0, y: 50, zoom: 2 };

    const overlay: RenderOverlayState = {
      selectedIds: new Set(),
      hoveredId: 'vis_0',
      hoveredGrip: null,
      activeGrip: null,
      previewEntities: [],
      rubberBands: [],
      selectionBox: null,
      snap: null,
      cursorScreen: { x: 400, y: 300 },
      cursorWorld: { x: 0, y: 50 },
      basePoint: null,
      activeCommand: null,
      theme: 'dark',
      showCrosshair: true,
    };

    const sceneMock = makeMockCanvasCtx();
    renderCadScene(sceneMock.ctx, 800, 600, doc, overlay);
    // All 50 visible lines should collapse into ~1 batched stroke() (plus grid/origin strokes),
    // and the 450 off-screen lines must NOT add 450 moveTo/lineTo calls!
    expect(sceneMock.calls.stroke ?? 0).toBeLessThan(30);
    expect(sceneMock.calls.lineTo ?? 0).toBeLessThan(350);

    const overlayMock = makeMockCanvasCtx();
    renderCadOverlay(overlayMock.ctx, 800, 600, doc, overlay);
    // Overlay only draws hovered entity + crosshair (< 20 stroke calls!)
    expect(overlayMock.calls.stroke ?? 0).toBeLessThan(20);
  });

  it('classifies heavy drawings for async IndexedDB autosave', () => {
    const small = createBlankDocument('Small', 'mm');
    expect(isHeavyAutosaveDoc(small)).toBe(false);

    const manyTop: CadDocument = createBlankDocument('ManyTop', 'mm');
    for (let i = 0; i < 4005; i++) {
      manyTop.entities.push({
        ...makeBaseProps(manyTop),
        id: `l_${i}`,
        type: 'line',
        p1: { x: 0, y: 0 },
        p2: { x: 1, y: 0 },
      });
    }
    expect(isHeavyAutosaveDoc(manyTop)).toBe(true);
  });

  it('renders overlay hover and grips in O(1) entity reads without scanning doc.entities', () => {
    const doc = createBlankDocument('OverlayO1Reads', 'mm');
    const N = 5000;
    for (let i = 0; i < N; i++) {
      doc.entities.push({
        ...makeBaseProps(doc),
        id: `ent_${i}`,
        type: 'line',
        p1: { x: i * 2, y: 0 },
        p2: { x: i * 2 + 1, y: 10 },
      });
    }
    doc.camera = { x: 5000, y: 5, zoom: 1 };

    let indexedReads = 0;
    const proxyEntities = new Proxy(doc.entities, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && prop.length > 0 && prop.charCodeAt(0) >= 48 && prop.charCodeAt(0) <= 57) {
          indexedReads++;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const proxyDoc: CadDocument = { ...doc, entities: proxyEntities };
    const overlay: RenderOverlayState = {
      selectedIds: new Set(['ent_0']),
      hoveredId: `ent_${N - 1}`,
      hoveredGrip: null,
      activeGrip: null,
      previewEntities: [],
      rubberBands: [],
      selectionBox: null,
      snap: null,
      cursorScreen: { x: 400, y: 300 },
      cursorWorld: { x: 5000, y: 5 },
      basePoint: null,
      activeCommand: null,
      theme: 'dark',
      showCrosshair: false,
    };

    // Warm lazy ID lookup cache once, then measure a live overlay frame (60-120 Hz path).
    renderCadOverlay(makeMockCanvasCtx().ctx, 800, 600, proxyDoc, overlay);
    indexedReads = 0;
    renderCadOverlay(makeMockCanvasCtx().ctx, 800, 600, proxyDoc, overlay);

    // Deterministic counter bound: must not scan all 5,000 entities on every overlay frame.
    expect(indexedReads).toBeLessThanOrEqual(20);

    // Also verify stretchOverlay.liveEntityIds does not scan doc.entities linearly.
    const stretchOverlay: RenderOverlayState = {
      ...overlay,
      hoveredId: null,
      selectedIds: new Set(),
      stretchOverlay: { liveEntityIds: new Set(['ent_1', `ent_${N - 2}`]) },
    };
    indexedReads = 0;
    renderCadOverlay(makeMockCanvasCtx().ctx, 800, 600, proxyDoc, stretchOverlay);
    expect(indexedReads).toBeLessThanOrEqual(20);
  });

  it('getEntityById matches Array.prototype.find semantics across edits and duplicates', () => {
    const doc = createBlankDocument('EntityByIdSemantics', 'mm');
    expect(getEntityById(doc, 'missing')).toBeUndefined();

    const first = { ...makeBaseProps(doc), id: 'a', type: 'line' as const, p1: { x: 0, y: 0 }, p2: { x: 1, y: 0 } };
    const mid = { ...makeBaseProps(doc), id: 'b', type: 'line' as const, p1: { x: 0, y: 1 }, p2: { x: 1, y: 1 } };
    const dup = { ...makeBaseProps(doc), id: 'a', type: 'line' as const, p1: { x: 9, y: 9 }, p2: { x: 10, y: 9 } };
    const last = { ...makeBaseProps(doc), id: 'c', type: 'line' as const, p1: { x: 0, y: 2 }, p2: { x: 1, y: 2 } };
    doc.entities.push(first, mid, dup, last);

    expect(getEntityById(doc, 'a')).toBe(first); // first occurrence wins like Array.prototype.find
    expect(getEntityById(doc, 'b')).toBe(mid);
    expect(getEntityById(doc, 'c')).toBe(last);
    expect(getEntityById(doc, 'nope')).toBeUndefined();

    // After deletion (new entities array), deleted ID is no longer found.
    const afterDelete: CadDocument = { ...doc, entities: doc.entities.filter((e) => e.id !== 'b') };
    expect(getEntityById(afterDelete, 'b')).toBeUndefined();
    expect(getEntityById(afterDelete, 'c')).toBe(last);
  });

  it('keeps overlay rendering O(1) as document size grows from 5,000 to 80,000 entities', () => {
    const makeCase = (n: number) => {
      const doc = createBlankDocument(`OverlayGrowth_${n}`, 'mm');
      for (let i = 0; i < n; i++) {
        doc.entities.push({
          ...makeBaseProps(doc),
          id: `e_${i}`,
          type: 'line',
          p1: { x: i * 2, y: 0 },
          p2: { x: i * 2 + 1, y: 5 },
        });
      }
      doc.camera = { x: n, y: 2.5, zoom: 1 };
      const overlay: RenderOverlayState = {
        selectedIds: new Set(['e_0']),
        hoveredId: `e_${n - 1}`,
        hoveredGrip: null,
        activeGrip: null,
        previewEntities: [],
        rubberBands: [],
        selectionBox: null,
        snap: null,
        cursorScreen: { x: 400, y: 300 },
        cursorWorld: { x: n, y: 2.5 },
        basePoint: null,
        activeCommand: null,
        theme: 'dark',
        showCrosshair: false,
      };
      // Warm WeakMap lookup once (simulating steady-state hover/pan/zoom frames).
      const ctx = makeMockCanvasCtx().ctx;
      renderCadOverlay(ctx, 800, 600, doc, overlay);
      return { doc, overlay, ctx };
    };
    const small = makeCase(5000);
    const big = makeCase(80000);
    expectGrowth({
      label: 'renderCadOverlay hover+grip (5k -> 80k)',
      sizes: [5000, 80000],
      maxRatio: 2.5,
      prepare: (n) => (n === 5000 ? small : big),
      measure: ({ doc, overlay, ctx }) => {
        for (let i = 0; i < 50; i++) renderCadOverlay(ctx, 800, 600, doc, overlay);
        return true;
      },
    });
  });

  it('indexes nested block and xref curve centers into centerBvh for O(log N) Center OSNAP', () => {
    const makeNestedBlocksDoc = (count: number) => {
      const doc = createBlankDocument(`BlockCenters_${count}`, 'mm');
      doc.blocks.LEAF = {
        name: 'LEAF',
        basePoint: { x: 0, y: 0 },
        entities: [
          { ...makeBaseProps(doc), id: 'lf_c', type: 'circle', center: { x: 10, y: 10 }, radius: 4 },
          {
            ...makeBaseProps(doc),
            id: 'lf_a',
            type: 'arc',
            center: { x: 50, y: 50 },
            radius: 30,
            startAngle: 0,
            endAngle: Math.PI / 4,
          },
          {
            ...makeBaseProps(doc),
            id: 'lf_p',
            type: 'polyline',
            closed: false,
            vertices: [
              { x: 0, y: 30, bulge: 1 },
              { x: 20, y: 30, bulge: 0 },
            ],
          },
        ],
      };
      doc.blocks.MID = {
        name: 'MID',
        basePoint: { x: 0, y: 0 },
        entities: [
          { ...makeBaseProps(doc), id: 'm_ins', type: 'insert', blockName: 'LEAF', position: { x: 5, y: 5 }, scaleX: 1, scaleY: 1, rotation: 0 },
        ],
      };
      doc.blocks.TOP = {
        name: 'TOP',
        basePoint: { x: 0, y: 0 },
        entities: [
          { ...makeBaseProps(doc), id: 't_ins', type: 'insert', blockName: 'MID', position: { x: 5, y: 5 }, scaleX: 1, scaleY: 1, rotation: 0 },
        ],
      };
      for (let i = 0; i < count; i++) {
        const gx = (i % 50) * 200;
        const gy = Math.floor(i / 50) * 200;
        doc.entities.push({
          ...makeBaseProps(doc),
          id: `top_${i}`,
          type: 'insert',
          blockName: 'TOP',
          position: { x: gx, y: gy },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
        });
      }
      return doc;
    };

    const doc = makeNestedBlocksDoc(400);
    // Add a uniform rotated+scaled loaded XREF with a circle at local (10, 0) -> rotated 90° and scaled 2x -> world (5000, 5020)
    doc.entities.push({
      ...makeBaseProps(doc),
      id: 'xref_1',
      type: 'xref',
      name: 'X1',
      fileName: 'x1.dxf',
      position: { x: 5000, y: 5000 },
      scaleX: 2,
      scaleY: 2,
      rotation: Math.PI / 2,
      loaded: true,
      opacity: 0.7,
      entities: [
        { ...makeBaseProps(doc), id: 'xr_c', type: 'circle', center: { x: 10, y: 0 }, radius: 5 },
      ],
    });
    // Add an XCLIP clipped insert where the circle at world (6020, 6020) is OUTSIDE the clip polygon [6000..6010]
    doc.entities.push({
      ...makeBaseProps(doc),
      id: 'ins_clipped',
      type: 'insert',
      blockName: 'TOP',
      position: { x: 6000, y: 6000 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      clipPolygon: [
        { x: 6000, y: 6000 },
        { x: 6008, y: 6000 },
        { x: 6008, y: 6008 },
        { x: 6000, y: 6008 },
      ],
    });

    const idx = getDocumentSceneIndex(doc);
    // Deterministic counter bound: zero composites left in linear fallback array!
    expect(idx.curvedCompositeIndices.length).toBe(0);

    // 1. Circle center in 3-level nested block: top_0 at (0,0) + (5,5) + (5,5) + (10,10) = (20,20)
    const cSnap = resolveSnap({ x: 20.5, y: 20.5 }, doc, 1, null);
    expect(cSnap.kind).toBe('center');
    expect(cSnap.point.x).toBeCloseTo(20, 4);
    expect(cSnap.point.y).toBeCloseTo(20, 4);

    // 2. Arc center in 3-level nested block: (0,0) + (10,10) + (50,50) = (60,60) (outside arc's own small bbox!)
    const aSnap = resolveSnap({ x: 60.5, y: 60.5 }, doc, 1, null);
    expect(aSnap.kind).toBe('center');
    expect(aSnap.point.x).toBeCloseTo(60, 4);
    expect(aSnap.point.y).toBeCloseTo(60, 4);

    // 3. Bulged polyline arc center in nested block: (0,30)-(20,30) bulge=1 -> semicircle center (10,30) + (10,10) = (20,40)
    const pSnap = resolveSnap({ x: 20.5, y: 40.5 }, doc, 1, null);
    expect(pSnap.kind).toBe('center');
    expect(pSnap.point.x).toBeCloseTo(20, 4);
    expect(pSnap.point.y).toBeCloseTo(40, 4);

    // 4. Rotated & scaled XREF circle center at (5000, 5020)
    const xSnap = resolveSnap({ x: 5000.5, y: 5020.5 }, doc, 1, null);
    expect(xSnap.kind).toBe('center');
    expect(xSnap.point.x).toBeCloseTo(5000, 4);
    expect(xSnap.point.y).toBeCloseTo(5020, 4);

    // 5. Center-only override (Shift+Right-Click -> Center) pointing on the rim of circle (20,20) r=4 -> rim at (24,20)
    const centerOnlyDoc: CadDocument = {
      ...doc,
      settings: {
        ...doc.settings,
        osnapModes: {
          endpoint: false,
          midpoint: false,
          center: true,
          quadrant: false,
          intersection: false,
          perpendicular: false,
          tangent: false,
          node: false,
          nearest: false,
          geometricCenter: false,
          extension: false,
          parallel: false,
          insertion: false,
        },
      },
    };
    const rimSnap = resolveSnap({ x: 24, y: 20 }, centerOnlyDoc, 5, null);
    expect(rimSnap.kind).toBe('center');
    expect(rimSnap.point.x).toBeCloseTo(20, 4);
    expect(rimSnap.point.y).toBeCloseTo(20, 4);

    // 6. Clipped XCLIP circle at (6020, 6020) outside clipPolygon must NOT snap!
    const clipSnap = resolveSnap({ x: 6020, y: 6020 }, doc, 1, null);
    expect(clipSnap.kind).toBeNull();

    // 7. Sublinear growth across 200 -> 3,200 nested blocks
    const smallDoc = makeNestedBlocksDoc(200);
    const bigDoc = makeNestedBlocksDoc(3200);
    getDocumentSceneIndex(smallDoc);
    getDocumentSceneIndex(bigDoc);
    expectGrowth({
      label: 'resolveSnap nested block centers (200 -> 3200)',
      sizes: [200, 3200],
      maxRatio: 4.0,
      prepare: (n) => (n === 200 ? smallDoc : bigDoc),
      measure: (d) => {
        let hits = 0;
        for (let k = 0; k < 20; k++) {
          const s = resolveSnap({ x: (k % 10) * 200 + 20.5, y: 20.5 }, d, 1, null);
          if (s.kind === 'center') hits++;
        }
        return hits;
      },
      check: (hits) => expect(hits).toBe(20),
    });
  });
});
