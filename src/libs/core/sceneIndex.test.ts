import { describe, expect, it } from 'vitest';
import {
  boxSelectionCandidates,
  CadDocument,
  clearDocumentSceneIndexCache,
  createBlankDocument,
  documentBBox,
  entityBBox,
  entityMatchesBox,
  FlatBvh2D,
  getDocumentSceneIndex,
  getEntityById,
  isHeavyAutosaveDoc,
  isLargeDocumentForIndex,
  makeBaseProps,
  MAX_BLOCK_RECURSION_DEPTH,
  pickBestEntity,
  resolveExtendedSnap,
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

  it('reuses DocumentSceneIndex across layer visibility/freeze toggles while strictly excluding hidden/frozen layers everywhere', () => {
    const doc = createBlankDocument('LayerVisReuseTest', 'mm');
    doc.layers.push(
      { name: 'L_VIS', color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, locked: false, frozen: false, printable: true },
      { name: 'L_HIDE', color: '#f97316', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, locked: false, frozen: false, printable: true },
      { name: 'L_FREEZE', color: '#a855f7', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, locked: false, frozen: false, printable: true },
    );

    // 180 visible baseline lines near origin [0..180, 0..10] so isLargeDocumentForIndex(doc) is true
    for (let i = 0; i < 180; i++) {
      doc.entities.push({
        ...makeBaseProps(doc),
        id: `base_${i}`,
        type: 'line',
        layer: 'L_VIS',
        p1: { x: i, y: 0 },
        p2: { x: i, y: 10 },
      });
    }

    // Top-level geometry on L_HIDE (around x=1000) and L_FREEZE (around x=2000)
    doc.entities.push(
      { ...makeBaseProps(doc), id: 'top_hide_line', type: 'line', layer: 'L_HIDE', p1: { x: 1000, y: 0 }, p2: { x: 1050, y: 0 } },
      { ...makeBaseProps(doc), id: 'top_hide_circle', type: 'circle', layer: 'L_HIDE', center: { x: 1100, y: 0 }, radius: 10 },
      { ...makeBaseProps(doc), id: 'top_hide_text', type: 'text', layer: 'L_HIDE', position: { x: 1200, y: 0 }, text: 'H', height: 5, rotation: 0, align: 'left' },
      { ...makeBaseProps(doc), id: 'top_freeze_line', type: 'line', layer: 'L_FREEZE', p1: { x: 2000, y: 0 }, p2: { x: 2050, y: 0 } },
      { ...makeBaseProps(doc), id: 'top_freeze_circle', type: 'circle', layer: 'L_FREEZE', center: { x: 2100, y: 0 }, radius: 10 },
      { ...makeBaseProps(doc), id: 'top_freeze_text', type: 'text', layer: 'L_FREEZE', position: { x: 2200, y: 0 }, text: 'F', height: 5, rotation: 0, align: 'left' },
    );

    // Mixed block on visible layer L_VIS: contains visible leaf near (3000,0), L_HIDE leaves at (3500,0), L_FREEZE leaves at (4500,0)
    doc.blocks.MIXED_BLK = {
      name: 'MIXED_BLK',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...makeBaseProps(doc), id: 'b_vis_l', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } },
        // Crossing lines on L_HIDE (intersection at 510, 0) + circle on L_HIDE (center 600, 0)
        { ...makeBaseProps(doc), id: 'b_hide_l1', type: 'line', layer: 'L_HIDE', p1: { x: 500, y: 0 }, p2: { x: 520, y: 0 } },
        { ...makeBaseProps(doc), id: 'b_hide_l2', type: 'line', layer: 'L_HIDE', p1: { x: 510, y: -10 }, p2: { x: 510, y: 10 } },
        { ...makeBaseProps(doc), id: 'b_hide_c', type: 'circle', layer: 'L_HIDE', center: { x: 600, y: 0 }, radius: 10 },
        // Lines + circle on L_FREEZE at offset +1500
        { ...makeBaseProps(doc), id: 'b_frz_l1', type: 'line', layer: 'L_FREEZE', p1: { x: 1500, y: 0 }, p2: { x: 1520, y: 0 } },
        { ...makeBaseProps(doc), id: 'b_frz_c', type: 'circle', layer: 'L_FREEZE', center: { x: 1600, y: 0 }, radius: 10 },
      ],
    };
    doc.entities.push({
      ...makeBaseProps(doc),
      id: 'ins_mixed',
      type: 'insert',
      layer: 'L_VIS',
      blockName: 'MIXED_BLK',
      position: { x: 3000, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    });

    // Insert itself on L_HIDE with layer-0 child (inherits L_HIDE!) at x=5000
    doc.blocks.L0_BLK = {
      name: 'L0_BLK',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...makeBaseProps(doc), id: 'l0_line', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 30, y: 0 } },
      ],
    };
    doc.entities.push({
      ...makeBaseProps(doc),
      id: 'ins_on_hide',
      type: 'insert',
      layer: 'L_HIDE',
      blockName: 'L0_BLK',
      position: { x: 5000, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    });

    // Loaded XREF on visible layer L_VIS with visible line at (6000,0), L_HIDE line+circle at (6500,0), L_FREEZE line+circle at (7500,0)
    doc.entities.push({
      ...makeBaseProps(doc),
      id: 'xref_mixed',
      type: 'xref',
      layer: 'L_VIS',
      name: 'XR_MIX',
      fileName: 'xrmix.dxf',
      position: { x: 6000, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      loaded: true,
      opacity: 0.7,
      entities: [
        { ...makeBaseProps(doc), id: 'xr_vis_l', type: 'line', layer: 'L_VIS', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 } },
        { ...makeBaseProps(doc), id: 'xr_hide_l', type: 'line', layer: 'L_HIDE', p1: { x: 500, y: 0 }, p2: { x: 520, y: 0 } },
        { ...makeBaseProps(doc), id: 'xr_hide_c', type: 'circle', layer: 'L_HIDE', center: { x: 600, y: 0 }, radius: 10 },
        { ...makeBaseProps(doc), id: 'xr_frz_l', type: 'line', layer: 'L_FREEZE', p1: { x: 1500, y: 0 }, p2: { x: 1520, y: 0 } },
        { ...makeBaseProps(doc), id: 'xr_frz_c', type: 'circle', layer: 'L_FREEZE', center: { x: 1600, y: 0 }, radius: 10 },
      ],
    });

    doc.settings.osnapModes = {
      ...doc.settings.osnapModes,
      endpoint: true,
      midpoint: true,
      center: true,
      intersection: true,
      insertion: true,
      extension: true,
    };

    const idxAllOn = getDocumentSceneIndex(doc);

    // Hide L_HIDE and freeze L_FREEZE without changing doc.entities or doc.blocks
    const docOff: CadDocument = {
      ...doc,
      layers: doc.layers.map((l) =>
        l.name === 'L_HIDE' ? { ...l, visible: false } : l.name === 'L_FREEZE' ? { ...l, frozen: true } : l,
      ),
    };

    // 1. ZERO index rebuild on layer toggle (exact same DocumentSceneIndex instance!)
    expect(getDocumentSceneIndex(docOff)).toBe(idxAllOn);

    // 2. pickBestEntity must NEVER hit hidden or frozen top-level, block leaf, block-on-hidden, or xref child
    expect(pickBestEntity(docOff, { x: 1025, y: 0 }, 5)).toBeNull(); // top L_HIDE
    expect(pickBestEntity(docOff, { x: 2025, y: 0 }, 5)).toBeNull(); // top L_FREEZE
    expect(pickBestEntity(docOff, { x: 3510, y: 0 }, 5)).toBeNull(); // block leaf L_HIDE
    expect(pickBestEntity(docOff, { x: 4510, y: 0 }, 5)).toBeNull(); // block leaf L_FREEZE
    expect(pickBestEntity(docOff, { x: 5015, y: 0 }, 5)).toBeNull(); // block insert on L_HIDE
    expect(pickBestEntity(docOff, { x: 6510, y: 0 }, 5)).toBeNull(); // xref child L_HIDE
    expect(pickBestEntity(docOff, { x: 7510, y: 0 }, 5)).toBeNull(); // xref child L_FREEZE
    // Visible parts MUST still be pickable!
    expect(pickBestEntity(docOff, { x: 3010, y: 0 }, 5)?.id).toBe('ins_mixed');
    expect(pickBestEntity(docOff, { x: 6010, y: 0 }, 5)?.id).toBe('xref_mixed');

    // 3. Window & Crossing box selection must NEVER select hidden or frozen objects, block leaves, or xref children
    const boxHits = (d: CadDocument, minX: number, maxX: number, crossing: boolean) => {
      const box = { minX, minY: -50, maxX, maxY: 50 };
      const ids: string[] = [];
      boxSelectionCandidates(d, box, (e) => {
        if (entityMatchesBox(e, box, crossing, d)) ids.push(e.id);
      });
      return ids;
    };
    for (const crossing of [false, true]) {
      expect(boxHits(docOff, 990, 1250, crossing)).toEqual([]); // top L_HIDE
      expect(boxHits(docOff, 1990, 2250, crossing)).toEqual([]); // top L_FREEZE
      expect(boxHits(docOff, 3490, 3650, crossing)).toEqual([]); // block leaf L_HIDE
      expect(boxHits(docOff, 4490, 4650, crossing)).toEqual([]); // block leaf L_FREEZE
      expect(boxHits(docOff, 4990, 5050, crossing)).toEqual([]); // insert on L_HIDE
      expect(boxHits(docOff, 6490, 6650, crossing)).toEqual([]); // xref child L_HIDE
      expect(boxHits(docOff, 7490, 7650, crossing)).toEqual([]); // xref child L_FREEZE
    }
    // Visible window around ins_mixed's visible leaf [3000..3020] MUST still select ins_mixed even in Window mode!
    expect(boxHits(docOff, 2990, 3030, false)).toEqual(['ins_mixed']);
    expect(boxHits(docOff, 5990, 6030, false)).toEqual(['xref_mixed']);

    // 4. OSNAP (resolveSnap & resolveExtendedSnap) must NEVER snap to hidden/frozen top-level, blocks, or xrefs
    for (const pt of [
      { x: 1000, y: 0 }, // top L_HIDE endpoint
      { x: 1100, y: 0 }, // top L_HIDE center
      { x: 2000, y: 0 }, // top L_FREEZE endpoint
      { x: 2100, y: 0 }, // top L_FREEZE center
      { x: 3500, y: 0 }, // block L_HIDE endpoint
      { x: 3510, y: 0 }, // block L_HIDE intersection
      { x: 3600, y: 0 }, // block L_HIDE circle center
      { x: 4500, y: 0 }, // block L_FREEZE endpoint
      { x: 4600, y: 0 }, // block L_FREEZE circle center
      { x: 5000, y: 0 }, // insert on L_HIDE endpoint
      { x: 6500, y: 0 }, // xref L_HIDE endpoint
      { x: 6600, y: 0 }, // xref L_HIDE circle center
      { x: 7500, y: 0 }, // xref L_FREEZE endpoint
      { x: 7600, y: 0 }, // xref L_FREEZE circle center
    ]) {
      expect(resolveSnap(pt, docOff, 1, null).kind).toBeNull();
    }
    // Extended OSNAP (INS & EXT) must ignore hidden/frozen text & lines
    expect(resolveExtendedSnap({ x: 1200, y: 0 }, docOff, 1, null)).toBeNull(); // top L_HIDE INS
    expect(resolveExtendedSnap({ x: 2200, y: 0 }, docOff, 1, null)).toBeNull(); // top L_FREEZE INS
    expect(resolveExtendedSnap({ x: 1060, y: 0 }, docOff, 1, null)).toBeNull(); // top L_HIDE EXT
    expect(resolveExtendedSnap({ x: 2060, y: 0 }, docOff, 1, null)).toBeNull(); // top L_FREEZE EXT
    // Visible block & xref endpoints still snap!
    expect(resolveSnap({ x: 3000.5, y: 0 }, docOff, 1, null).kind).toBe('endpoint');
    expect(resolveSnap({ x: 6000.5, y: 0 }, docOff, 1, null).kind).toBe('endpoint');

    // 5. ZOOM E (documentBBox) must exclude hidden/frozen top-level, block leaves, AND xref children!
    // Max visible X is xref_mixed's visible line at 6020 (NOT 7610 from frozen xref circle, NOT 4610 from frozen block circle!)
    const bbOff = documentBBox(docOff);
    expect(bbOff.maxX).toBeCloseTo(6020, 4);

    // 6. Round-trip safety: build index while layers are OFF, then turn them BACK ON -> everything reappears!
    clearDocumentSceneIndexCache();
    const idxBuiltWhileOff = getDocumentSceneIndex(docOff);
    expect(getDocumentSceneIndex(doc)).toBe(idxBuiltWhileOff);
    expect(documentBBox(doc).maxX).toBeCloseTo(7610, 4);
    expect(pickBestEntity(doc, { x: 7510, y: 0 }, 5)?.id).toBe('xref_mixed');
    expect(pickBestEntity(doc, { x: 3510, y: 0 }, 5)?.id).toBe('ins_mixed');
    expect(resolveSnap({ x: 3600, y: 0 }, doc, 1, null).kind).toBe('center');
    expect(resolveSnap({ x: 7600, y: 0 }, doc, 1, null).kind).toBe('center');

    // 7. renderCadScene draws zero extra geometry for hidden/frozen top-level, block-leaf, and xref-child regions
    const ovEmpty: RenderOverlayState = {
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
    };
    const emptyBaselineDoc = createBlankDocument('EmptyCamRef', 'mm');
    emptyBaselineDoc.settings.gridVisible = false;
    for (const camX of [1500, 3550, 4550]) {
      emptyBaselineDoc.camera = { x: camX, y: 0, zoom: 2 };
      const refMock = makeMockCanvasCtx();
      renderCadScene(refMock.ctx, 800, 600, emptyBaselineDoc, ovEmpty);

      const hiddenCamDoc: CadDocument = {
        ...docOff,
        settings: { ...docOff.settings, gridVisible: false },
        camera: { x: camX, y: 0, zoom: 2 },
      };
      const offMock = makeMockCanvasCtx();
      renderCadScene(offMock.ctx, 800, 600, hiddenCamDoc, ovEmpty);
      expect(offMock.calls.stroke ?? 0).toBe(refMock.calls.stroke ?? 0);
      expect(offMock.calls.arc ?? 0).toBe(refMock.calls.arc ?? 0);
    }
  });

  it('reuses cached topBounds and memoized construction-line check during box selection without rescanning blocks', () => {
    const doc = createBlankDocument('BoxSelFastPath', 'mm');
    doc.layers.push({
      name: 'L_SUB_HIDE',
      color: '#f97316',
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      visible: true,
      locked: false,
      frozen: false,
      printable: true,
    });
    doc.blocks.PART = {
      name: 'PART',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...makeBaseProps(doc), id: 'p_l', type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
        { ...makeBaseProps(doc), id: 'p_h', type: 'line', layer: 'L_SUB_HIDE', p1: { x: 100, y: 0 }, p2: { x: 110, y: 0 } },
      ],
    };
    doc.blocks.HAS_XLINE = {
      name: 'HAS_XLINE',
      basePoint: { x: 0, y: 0 },
      entities: [
        { ...makeBaseProps(doc), id: 'xl_1', type: 'xline', origin: { x: 0, y: 0 }, dir: { x: 1, y: 0 } },
      ],
    };
    for (let i = 0; i < 400; i++) {
      doc.entities.push({
        ...makeBaseProps(doc),
        id: `ins_${i}`,
        type: 'insert',
        blockName: 'PART',
        position: { x: (i % 20) * 20, y: Math.floor(i / 20) * 20 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
      });
    }
    doc.entities.push({
      ...makeBaseProps(doc),
      id: 'ins_xline',
      type: 'insert',
      blockName: 'HAS_XLINE',
      position: { x: 5000, y: 50 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    });

    let blockReads = 0;
    const proxyBlocks = new Proxy(doc.blocks, {
      get(target, prop, receiver) {
        if (typeof prop === 'string') blockReads++;
        return Reflect.get(target, prop, receiver);
      },
    });
    const proxyDoc: CadDocument = { ...doc, blocks: proxyBlocks };
    // Warm scene index + memoized construction-line check
    getDocumentSceneIndex(proxyDoc);
    const box = { minX: -10, minY: -10, maxX: 600, maxY: 600 };

    // Warm once (e.g. memoize construction line flag), then count deterministic block reads on a Window select
    boxSelectionCandidates(proxyDoc, box, (e, bb) => {
      entityMatchesBox(e, box, false, proxyDoc, 0, bb);
    });
    blockReads = 0;
    const fastWin: string[] = [];
    boxSelectionCandidates(proxyDoc, box, (e, bb) => {
      if (entityMatchesBox(e, box, false, proxyDoc, 0, bb)) fastWin.push(e.id);
    });

    // Deterministic counter bound: must NOT walk doc.blocks 400+ times for non-xline inserts!
    expect(blockReads).toBeLessThanOrEqual(20);

    // Exact parity against unaccelerated entityMatchesBox for both Window and Crossing
    const refWin = doc.entities.filter((e) => entityMatchesBox(e, box, false, doc)).map((e) => e.id).sort();
    expect(fastWin.sort()).toEqual(refWin);
    expect(fastWin).not.toContain('ins_xline');

    const fastCross: string[] = [];
    boxSelectionCandidates(doc, box, (e, bb) => {
      if (entityMatchesBox(e, box, true, doc, 0, bb)) fastCross.push(e.id);
    });
    const refCross = doc.entities.filter((e) => entityMatchesBox(e, box, true, doc)).map((e) => e.id).sort();
    expect(fastCross.sort()).toEqual(refCross);
    expect(fastCross).toContain('ins_xline');

    // Hidden layer parity: hiding L_SUB_HIDE shrinks PART's visible bbox from [0..110] to [0..10]
    const docHidden: CadDocument = {
      ...doc,
      layers: doc.layers.map((l) => (l.name === 'L_SUB_HIDE' ? { ...l, visible: false } : l)),
    };
    const tightBox = { minX: -5, minY: -5, maxX: 15, maxY: 5 };
    const hidWin: string[] = [];
    boxSelectionCandidates(docHidden, tightBox, (e, bb) => {
      if (entityMatchesBox(e, tightBox, false, docHidden, 0, bb)) hidWin.push(e.id);
    });
    expect(hidWin).toEqual(['ins_0']);
  });
});
