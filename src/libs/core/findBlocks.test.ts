import { describe, expect, it } from 'vitest';
import { expectGrowth } from '../../test-support/growth';
import type { Point2D } from '@geom/index';
import { createBlankDocument, type CadDocument, type CadEntity, type InsertEntity } from './types';
import { makeBaseProps, resolveInsertEntities } from './entityOps';
import {
  convertFindBlocksResult,
  defaultFindBlocksTolerance,
  findIdenticalGroups,
  isValidFindBlocksName,
  nextFindBlocksName,
} from './findBlocks';

/** Places points: optional mirror in the local Y axis, then rotation (degrees), then translation. */
interface Place { rot?: number; dx?: number; dy?: number; mirror?: boolean; scale?: number }

function placer({ rot = 0, dx = 0, dy = 0, mirror = false, scale = 1 }: Place) {
  const a = (rot * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const p = (x: number, y: number): Point2D => {
    const mx = (mirror ? -x : x) * scale;
    const my = y * scale;
    return { x: c * mx - s * my + dx, y: s * mx + c * my + dy };
  };
  return { p, a, mirror, scale };
}

function drawing() {
  const doc = createBlankDocument('Test', 'mm');
  // Loosely typed on purpose: the tests build every object kind with optional overrides.
  const add = (e: Record<string, unknown>): CadEntity => {
    const entity = { ...makeBaseProps(doc), ...e } as unknown as CadEntity;
    doc.entities.push(entity);
    return entity;
  };
  return { doc, add };
}

/**
 * An asymmetric part (mirroring gives a different shape): an outline with one bulged edge, a hole, a slot line and
 * a quarter arc. Returns the ids of its objects.
 */
function part(add: ReturnType<typeof drawing>['add'], place: Place, extra: Partial<CadEntity> = {}): string[] {
  const { p, a, mirror, scale } = placer(place);
  const sign = mirror ? -1 : 1;
  const ids: string[] = [];
  const v = [p(0, 0), p(40, 0), p(40, 10), p(25, 25), p(0, 20)];
  ids.push(add({ type: 'polyline', closed: true, vertices: v.map((q, i) => ({ ...q, bulge: i === 1 ? 0.4 * sign : 0 })), ...extra }).id);
  const hc = p(10, 8);
  ids.push(add({ type: 'circle', center: hc, radius: 3 * scale, ...extra }).id);
  ids.push(add({ type: 'line', p1: p(20, 5), p2: p(32, 5), ...extra }).id);
  // Quarter arc from local 0° to 90° around (30, 15); a mirror turns it into 90°..180° and flips the direction.
  const ac = p(30, 15);
  const s0 = mirror ? Math.PI - Math.PI / 2 : 0;
  const s1 = mirror ? Math.PI : Math.PI / 2;
  ids.push(add({ type: 'arc', center: ac, radius: 4 * scale, startAngle: s0 + a, endAngle: s1 + a, ...extra }).id);
  return ids;
}

const sel = (ids: readonly string[]) => new Set(ids);

describe('FINDBLOCKS group matcher', () => {
  it('finds moved copies (rotation 0) and ignores the selection itself', () => {
    const { doc, add } = drawing();
    const seed = part(add, {});
    part(add, { dx: 100 });
    part(add, { dx: 0, dy: 80 });
    part(add, { dx: 250, dy: -40 });
    const res = findIdenticalGroups(doc, sel(seed));
    expect(res.status).toBe('ok');
    expect(res.matches).toHaveLength(3);
    for (const m of res.matches) {
      expect(m.rotation).toBe(0);
      expect(m.entityIds).toHaveLength(4);
      expect(m.entityIds.some((id) => seed.includes(id))).toBe(false);
    }
    expect(res.basePoint).toEqual({ x: 0, y: 0 });
    expect(res.matches.map((m) => m.position)).toEqual([{ x: 100, y: 0 }, { x: 0, y: 80 }, { x: 250, y: -40 }]);
  });

  it('finds copies turned 90° and gives them an exact quarter-turn rotation', () => {
    const { doc, add } = drawing();
    const seed = part(add, {});
    part(add, { rot: 90, dx: 200, dy: 0 });
    part(add, { rot: 180, dx: 400, dy: 0 });
    part(add, { rot: 270, dx: 600, dy: 0 });
    const res = findIdenticalGroups(doc, sel(seed));
    expect(res.status).toBe('ok');
    expect(res.matches.map((m) => m.rotation)).toEqual([Math.PI / 2, Math.PI, (3 * Math.PI) / 2]);
  });

  it('finds copies at an arbitrary rotation', () => {
    const { doc, add } = drawing();
    const seed = part(add, {});
    part(add, { rot: 37.3, dx: 123.456, dy: -78.9 });
    part(add, { rot: -151.7, dx: -300, dy: 410 });
    const res = findIdenticalGroups(doc, sel(seed));
    expect(res.status).toBe('ok');
    expect(res.matches).toHaveLength(2);
    expect(res.matches[0].rotation).toBeCloseTo((37.3 * Math.PI) / 180, 9);
    expect(res.matches[1].rotation).toBeCloseTo(((360 - 151.7) * Math.PI) / 180, 9);
    expect(res.matches[0].position.x).toBeCloseTo(123.456, 9);
    expect(res.matches[0].position.y).toBeCloseTo(-78.9, 9);
  });

  it('rejects mirrored and scaled copies', () => {
    const { doc, add } = drawing();
    const seed = part(add, {});
    part(add, { mirror: true, dx: 200 });
    part(add, { mirror: true, rot: 90, dx: 400 });
    part(add, { scale: 1.01, dx: 600 });
    part(add, { rot: 45, dx: 800 });
    const res = findIdenticalGroups(doc, sel(seed));
    expect(res.status).toBe('ok');
    expect(res.matches).toHaveLength(1);
    expect(res.matches[0].rotation).toBeCloseTo(Math.PI / 4, 9);
  });

  it('reports none when only mirrored copies exist', () => {
    const { doc, add } = drawing();
    const seed = part(add, {});
    part(add, { mirror: true, dx: 200 });
    const res = findIdenticalGroups(doc, sel(seed));
    expect(res.status).toBe('none');
    expect(res.matches).toHaveLength(0);
  });

  it('applies the tolerance: small drift matches, larger drift does not, a wider tolerance accepts it', () => {
    const { doc, add } = drawing();
    const seed = part(add, {});
    const tol = findIdenticalGroups(doc, sel(seed)).tolerance;
    expect(tol).toBeGreaterThan(1e-5);
    const near = part(add, { dx: 100 });
    const far = part(add, { dx: 200 });
    const nudge = (id: string, d: number) => {
      const e = doc.entities.find((x) => x.id === id)!;
      if (e.type === 'line') e.p2 = { x: e.p2.x + d, y: e.p2.y };
    };
    nudge(near[2], tol * 0.3);
    nudge(far[2], tol * 5);
    const res = findIdenticalGroups(doc, sel(seed));
    expect(res.tolerance).toBe(tol);
    expect(res.matches).toHaveLength(1);
    expect(res.matches[0].entityIds).toContain(near[2]);
    const wide = findIdenticalGroups(doc, sel(seed), { tolerance: tol * 10 });
    expect(wide.matches).toHaveLength(2);
  });

  it('uses at least 0.00001 units and one millionth of the selection size as default tolerance', () => {
    expect(defaultFindBlocksTolerance(0)).toBe(1e-5);
    expect(defaultFindBlocksTolerance(1)).toBe(1e-5);
    expect(defaultFindBlocksTolerance(1000)).toBeCloseTo(1e-3, 15);
  });

  it('requires the same layer, colour and linetype per object', () => {
    const { doc, add } = drawing();
    doc.layers.push({ ...doc.layers[0], name: 'Other' });
    const seed = part(add, {});
    part(add, { dx: 100 }, { layer: 'Other' });
    part(add, { dx: 200 }, { color: '#ff0000' });
    part(add, { dx: 300 }, { linetype: 'DASHED' });
    expect(findIdenticalGroups(doc, sel(seed)).status).toBe('none');
  });

  it('matches lines, polylines and arcs stored in the other direction or from another start vertex', () => {
    const { doc, add } = drawing();
    const seed = part(add, {});
    const copy = part(add, { rot: 30, dx: 150, dy: 20 });
    for (const id of copy) {
      const e = doc.entities.find((x) => x.id === id)!;
      if (e.type === 'line') [e.p1, e.p2] = [e.p2, e.p1];
      if (e.type === 'arc') {
        [e.startAngle, e.endAngle] = [e.endAngle, e.startAngle];
        e.clockwise = true;
      }
      if (e.type === 'polyline') {
        // Reverse the closed outline and start it at another vertex. Bulges move to the other end and change sign.
        const n = e.vertices.length;
        const rev = e.vertices.map((_, i) => {
          const from = e.vertices[(n - i) % n];
          const seg = e.vertices[(2 * n - i - 1) % n];
          return { x: from.x, y: from.y, bulge: -(seg.bulge ?? 0) };
        });
        e.vertices = [...rev.slice(2), ...rev.slice(0, 2)];
      }
    }
    const res = findIdenticalGroups(doc, sel(seed));
    expect(res.status).toBe('ok');
    expect(res.matches).toHaveLength(1);
    expect(res.matches[0].rotation).toBeCloseTo(Math.PI / 6, 9);
  });

  it('never lets two copies share an object, and skips hidden or locked copies', () => {
    const { doc, add } = drawing();
    doc.layers.push({ ...doc.layers[0], name: 'Locked', locked: true });
    // Seed: two parallel lines. Three parallel lines in a row contain two overlapping copies; only one is taken.
    const l = (x1: number, y1: number, x2: number, y2: number, extra: Partial<CadEntity> = {}) =>
      add({ type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 }, ...extra }).id;
    const seed = [l(0, 0, 10, 0), l(0, 5, 10, 5)];
    l(100, 0, 110, 0); l(100, 5, 110, 5); l(100, 10, 110, 10);
    l(200, 0, 210, 0, { visible: false }); l(200, 5, 210, 5, { visible: false });
    l(300, 0, 310, 0, { layer: 'Locked' }); l(300, 5, 310, 5, { layer: 'Locked' });
    const res = findIdenticalGroups(doc, sel(seed));
    const all = res.matches.flatMap((m) => m.entityIds);
    expect(new Set(all).size).toBe(all.length);
    // The 3-line stack holds one disjoint copy (upright or turned 180°); hidden and locked pairs are skipped.
    expect(res.matches).toHaveLength(1);
  });

  it('matches circles alone: one circle by position, two circles also by rotation', () => {
    const { doc, add } = drawing();
    const c = (x: number, y: number, r: number) => add({ type: 'circle', center: { x, y }, radius: r }).id;
    const one = c(0, 0, 2);
    c(10, 10, 2); c(20, 20, 2); c(30, 30, 2.5);
    expect(findIdenticalGroups(doc, sel([one])).matches).toHaveLength(2);

    const two = drawing();
    const c2 = (x: number, y: number, r: number) => two.add({ type: 'circle', center: { x, y }, radius: r }).id;
    const seed = [c2(0, 0, 1), c2(10, 0, 2)];
    c2(100, 100, 1); c2(100, 110, 2); // turned 90°
    c2(200, 0, 1); c2(212, 0, 2); // wrong spacing
    const res = findIdenticalGroups(two.doc, sel(seed));
    expect(res.matches).toHaveLength(1);
    expect(res.matches[0].rotation).toBe(Math.PI / 2);
  });

  it('matches full and partial ellipses and points', () => {
    const { doc, add } = drawing();
    const shape = (pl: Place) => {
      const { p, a } = placer(pl);
      return [
        add({ type: 'ellipse', center: p(0, 0), rx: 8, ry: 3, rotation: a }).id,
        add({ type: 'ellipse', center: p(20, 0), rx: 6, ry: 2, rotation: a + 0.3, startAngle: 0.2, endAngle: 2.1 }).id,
        add({ type: 'point', position: p(5, 9) }).id,
      ];
    };
    const seed = shape({});
    shape({ rot: 63, dx: 100 });
    shape({ rot: 180, dx: 200 });
    const res = findIdenticalGroups(doc, sel(seed));
    expect(res.matches).toHaveLength(2);
  });

  it('stops with a clear status for empty, unsupported and linked selections', () => {
    const { doc, add } = drawing();
    const seed = part(add, {});
    part(add, { dx: 100 });
    expect(findIdenticalGroups(doc, new Set()).status).toBe('empty');
    const text = add({ type: 'text', position: { x: 0, y: 0 }, text: 'A', height: 2, rotation: 0 }).id;
    const bad = findIdenticalGroups(doc, sel([...seed, text]));
    expect(bad.status).toBe('unsupported');
    expect(bad.unsupportedTypes).toEqual(['text']);
    doc.constraints = [{ id: 'c1', category: 'geometric', kind: 'horizontal', entityIds: [seed[2]] }];
    expect(findIdenticalGroups(doc, sel(seed)).status).toBe('linked');
  });

  it('does not change the drawing while searching', () => {
    const { doc, add } = drawing();
    const seed = part(add, {});
    part(add, { rot: 90, dx: 100 });
    const before = structuredClone(doc);
    findIdenticalGroups(doc, sel(seed));
    expect(doc).toEqual(before);
  });

  it('handles a large drawing with many copies and unrelated geometry', () => {
    const { doc, add } = drawing();
    const seed = part(add, {});
    for (let i = 1; i <= 400; i++) part(add, { rot: (i * 47) % 360, dx: (i % 20) * 120, dy: Math.floor(i / 20) * 120 });
    for (let i = 0; i < 2000; i++) add({ type: 'line', p1: { x: i, y: -50 }, p2: { x: i + 0.5, y: -60 } });
    const res = findIdenticalGroups(doc, sel(seed));
    expect(res.matches).toHaveLength(400);
  });

  // core-find-scripts-01: a big drawing must not get disproportionately slower. Searching and converting 4x as many
  // copies (with 4x as much other geometry) may cost about 4x, measured against the small drawing in the same run.
  it('a drawing with 4x as many copies costs about 4x to search and convert, not more', () => {
    const build = (n: number) => {
      const { doc, add } = drawing();
      const seed = part(add, {});
      for (let i = 1; i <= n; i++) part(add, { rot: (i * 47) % 360, dx: (i % 20) * 120, dy: Math.floor(i / 20) * 120 });
      for (let i = 0; i < n * 5; i++) add({ type: 'line', p1: { x: i, y: -50 }, p2: { x: i + 0.5, y: -60 } });
      return { doc, seed };
    };
    expectGrowth({
      label: 'FINDBLOCKS search + convert',
      sizes: [150, 600],
      prepare: build,
      measure: ({ doc, seed }) => {
        const res = findIdenticalGroups(doc, sel(seed));
        return { matches: res.matches.length, conv: convertFindBlocksResult(doc, res, 'Part') };
      },
      check: (r, n) => {
        expect(r.matches).toBe(n);
        expect(r.conv.doc.entities.filter((e) => e.type === 'insert')).toHaveLength(n + 1);
      },
    });
  });
});

describe('FINDBLOCKS conversion', () => {
  function geometryKey(doc: CadDocument, ents: readonly CadEntity[]): string[] {
    const r = (n: number) => (Math.abs(n) < 1e-7 ? 0 : n).toFixed(6);
    const pt = (p: Point2D) => `${r(p.x)},${r(p.y)}`;
    return ents.map((e) => {
      switch (e.type) {
        case 'line': return `L ${[pt(e.p1), pt(e.p2)].sort().join(' ')}`;
        case 'circle': return `C ${pt(e.center)} ${r(e.radius)}`;
        case 'arc': return `A ${pt(e.center)} ${r(e.radius)}`;
        case 'polyline': return `P ${e.vertices.map(pt).sort().join(' ')}`;
        default: return e.type;
      }
    }).sort();
  }

  it('replaces the selection and every copy with inserts of one new block that look the same', () => {
    const { doc, add } = drawing();
    const seed = part(add, {});
    const copyA = part(add, { rot: 90, dx: 200 });
    const copyB = part(add, { rot: 33, dx: -120, dy: 60 });
    const keep = add({ type: 'line', p1: { x: -500, y: -500 }, p2: { x: -400, y: -500 } }).id;
    const res = findIdenticalGroups(doc, sel(seed));
    const expectedA = geometryKey(doc, doc.entities.filter((e) => copyA.includes(e.id)));
    const expectedB = geometryKey(doc, doc.entities.filter((e) => copyB.includes(e.id)));
    const before = structuredClone(doc);

    const name = nextFindBlocksName(doc);
    expect(name).toBe('Block_1');
    const out = convertFindBlocksResult(doc, res, name);
    expect(doc).toEqual(before);
    expect(out.insertIds).toHaveLength(3);
    expect(out.doc.blocks[name].entities).toHaveLength(4);
    expect(out.doc.blocks[name].basePoint).toEqual(res.basePoint);
    expect(out.doc.entities).toHaveLength(4);
    expect(out.doc.entities.some((e) => e.id === keep)).toBe(true);
    const inserts = out.doc.entities.filter((e): e is InsertEntity => e.type === 'insert');
    expect(inserts.map((i) => i.id)).toEqual(out.insertIds);
    expect(geometryKey(out.doc, resolveInsertEntities(inserts[1], out.doc))).toEqual(expectedA);
    expect(geometryKey(out.doc, resolveInsertEntities(inserts[2], out.doc))).toEqual(expectedB);
    expect(inserts[0].rotation).toBe(0);
    expect(inserts[1].rotation).toBe(Math.PI / 2);
    expect(nextFindBlocksName(out.doc)).toBe('Block_2');
  });

  it('converts only exact copies: text, hatches, existing blocks and near, mirrored or scaled copies stay as they were', () => {
    const { doc, add } = drawing();
    const seed = part(add, {});
    const exact = part(add, { rot: 30, dx: 200 });
    const mirrored = part(add, { mirror: true, dx: 400 });
    const scaled = part(add, { scale: 1.2, dx: 600 });
    // A small difference: the same part, but the hole is 0.05 larger.
    const near = part(add, { dx: 800 });
    const hole = doc.entities.find((e) => e.id === near[1])!;
    if (hole.type === 'circle') hole.radius += 0.05;
    // A label and a hatch next to the copies, and the same part already as a block with an insert.
    const label = add({ type: 'text', position: { x: 200, y: 40 }, text: 'PART A', height: 5, rotation: 0 }).id;
    const hatch = add({
      type: 'hatch', pattern: 'ANSI31', scale: 1, angle: 0,
      loops: [[{ x: 0, y: -40 }, { x: 40, y: -40 }, { x: 40, y: -20 }, { x: 0, y: -20 }]],
    }).id;
    const blockParts = doc.entities.filter((e) => seed.includes(e.id)).map((e) => ({ ...structuredClone(e), id: `b-${e.id}` }));
    doc.blocks.EXISTING = { name: 'EXISTING', basePoint: { x: 0, y: 0 }, entities: blockParts };
    const insert = add({ type: 'insert', blockName: 'EXISTING', position: { x: 1000, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 }).id;
    const before = structuredClone(doc);

    const res = findIdenticalGroups(doc, sel(seed));
    expect(res.matches.map((m) => [...m.entityIds].sort())).toEqual([[...exact].sort()]);
    const out = convertFindBlocksResult(doc, res, 'PART');
    const untouched = [...mirrored, ...scaled, ...near, label, hatch, insert];
    for (const id of untouched) {
      expect(out.doc.entities.find((e) => e.id === id), id).toEqual(before.entities.find((e) => e.id === id));
    }
    expect(out.doc.blocks.EXISTING).toEqual(before.blocks.EXISTING);
    expect(out.doc.entities.filter((e) => e.type === 'insert' && e.blockName === 'PART')).toHaveLength(2);
    expect(out.doc.entities).toHaveLength(untouched.length + 2);
  });

  it('refuses taken or invalid names and results without copies', () => {
    const { doc, add } = drawing();
    const seed = part(add, {});
    part(add, { dx: 100 });
    const res = findIdenticalGroups(doc, sel(seed));
    doc.blocks.Taken = { name: 'Taken', basePoint: { x: 0, y: 0 }, entities: [] };
    expect(convertFindBlocksResult(doc, res, 'Taken').doc).toBe(doc);
    expect(convertFindBlocksResult(doc, res, 'bad/name').doc).toBe(doc);
    expect(convertFindBlocksResult(doc, { ...res, status: 'none', matches: [] }, 'Fine').doc).toBe(doc);
    expect(isValidFindBlocksName('Door 90')).toBe(true);
    expect(isValidFindBlocksName('*U1')).toBe(false);
    expect(isValidFindBlocksName('  ')).toBe(false);
  });

  it('puts the inserts on the shared layer of the selection, else on layer 0', () => {
    const { doc, add } = drawing();
    doc.layers.push({ ...doc.layers[0], name: 'Parts' });
    doc.currentLayer = 'Parts';
    const seed = part(add, {}, { layer: 'Parts' });
    part(add, { dx: 100 }, { layer: 'Parts' });
    const out = convertFindBlocksResult(doc, findIdenticalGroups(doc, sel(seed)), 'P');
    expect(out.doc.entities.filter((e) => e.type === 'insert').map((e) => e.layer)).toEqual(['Parts', 'Parts']);

    const mixed = drawing();
    mixed.doc.layers.push({ ...mixed.doc.layers[0], name: 'Holes' });
    mixed.doc.currentLayer = 'Holes';
    const l = mixed.add({ type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }).id;
    const c = mixed.add({ type: 'circle', center: { x: 5, y: 5 }, radius: 1, layer: 'Holes' }).id;
    mixed.doc.entities[0].layer = '0';
    mixed.add({ type: 'line', p1: { x: 50, y: 0 }, p2: { x: 60, y: 0 }, layer: '0' });
    mixed.add({ type: 'circle', center: { x: 55, y: 5 }, radius: 1, layer: 'Holes' });
    const out2 = convertFindBlocksResult(mixed.doc, findIdenticalGroups(mixed.doc, sel([l, c])), 'M');
    expect(out2.doc.entities.filter((e) => e.type === 'insert').map((e) => e.layer)).toEqual(['0', '0']);
  });
});
