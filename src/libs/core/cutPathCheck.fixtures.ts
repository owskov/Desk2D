/**
 * Synthetic drawings for the cut-path check (kontrol-foer-eksport-laser-01). Own work, no customer data: plain
 * rectangles, circles and lines in millimetres, built in code so every case states exactly what is wrong with it.
 */
import { createBlankDocument, createId } from './index';
import type { CadDocument, CadEntity, Layer } from './types';

type Pt = { x: number; y: number };
const base = (layer: string) => ({ layer, color: 'BYLAYER', linetype: 'CONTINUOUS', lineweight: -1, ltscale: 1, visible: true });

export const line = (p1: Pt, p2: Pt, layer = 'CUT'): CadEntity => ({ ...base(layer), id: createId(), type: 'line', p1, p2 }) as CadEntity;
export const circle = (center: Pt, radius: number, layer = 'CUT'): CadEntity => ({ ...base(layer), id: createId(), type: 'circle', center, radius }) as CadEntity;
/** Angles in radians, counter-clockwise from start to end. */
export const arc = (center: Pt, radius: number, startAngle: number, endAngle: number, layer = 'CUT'): CadEntity =>
  ({ ...base(layer), id: createId(), type: 'arc', center, radius, startAngle, endAngle }) as CadEntity;
export const insert = (blockName: string, position: Pt, layer = 'CUT'): CadEntity =>
  ({ ...base(layer), id: createId(), type: 'insert', blockName, position, scaleX: 1, scaleY: 1, rotation: 0 }) as CadEntity;

/** A W × H rectangle of four loose lines; `gap` opens its last corner (the left edge stops short of the start). */
export function rectLines(x: number, y: number, w: number, h: number, gap = 0, layer = 'CUT'): CadEntity[] {
  return [
    line({ x, y }, { x: x + w, y }, layer),
    line({ x: x + w, y }, { x: x + w, y: y + h }, layer),
    line({ x: x + w, y: y + h }, { x, y: y + h }, layer),
    line({ x, y: y + h }, { x, y: y + gap }, layer),
  ];
}

export function makeDoc(entities: CadEntity[], extraLayers: Partial<Layer>[] = [], blocks: CadDocument['blocks'] = {}): CadDocument {
  const doc = createBlankDocument('cut-check', 'mm');
  const layers = [...doc.layers];
  for (const l of [{ name: 'CUT' }, ...extraLayers]) {
    if (layers.some((x) => x.name === l.name)) continue;
    layers.push({ ...doc.layers[0], ...l } as Layer);
  }
  return { ...doc, layers, entities, blocks: { ...doc.blocks, ...blocks } };
}

/**
 * The cover plate of the UX round (K4/K5), rebuilt from its description: 400 × 200 with R10 corners as loose lines and
 * arcs, eight double paths (exact copies, partial overlaps, a short piece on an edge, a hole drawn twice), a 120 × 60
 * window and eight Ø1.5 holes that are too small for a 3 mm plate. All its outlines close; nothing is really open.
 */
export function coverPlate(layer = 'KONTUR'): CadDocument {
  const W = 400, H = 200, R = 10, d = Math.PI / 180;
  const e: CadEntity[] = [
    line({ x: R, y: 0 }, { x: W - R, y: 0 }, layer), line({ x: W, y: R }, { x: W, y: H - R }, layer),
    line({ x: W - R, y: H }, { x: R, y: H }, layer), line({ x: 0, y: H - R }, { x: 0, y: R }, layer),
    arc({ x: W - R, y: R }, R, 270 * d, 360 * d, layer), arc({ x: W - R, y: H - R }, R, 0, 90 * d, layer),
    arc({ x: R, y: H - R }, R, 90 * d, 180 * d, layer), arc({ x: R, y: R }, R, 180 * d, 270 * d, layer),
    // double paths: the bottom edge again in two overlapping pieces, the right edge exactly twice
    line({ x: R, y: 0 }, { x: 220, y: 0 }, layer), line({ x: 180, y: 0 }, { x: W - R, y: 0 }, layer), line({ x: W, y: R }, { x: W, y: H - R }, layer),
    // a 0.2 mm piece lying on the top edge
    line({ x: 150, y: H }, { x: 150.2, y: H }, layer),
    // window 120 × 60 with its left side drawn twice (once 0.1 mm short)
    line({ x: 140, y: 70 }, { x: 260, y: 70 }, layer), line({ x: 260, y: 70 }, { x: 260, y: 130 }, layer),
    line({ x: 260, y: 130 }, { x: 140, y: 130 }, layer), line({ x: 140, y: 130 }, { x: 140, y: 70.1 }, layer),
    line({ x: 140, y: 130 }, { x: 140, y: 70 }, layer),
  ];
  for (const [x, y] of [[30, 30], [200, 30], [370, 30], [30, 170], [200, 170], [370, 170]]) e.push(circle({ x, y }, 6, layer));
  e.push(circle({ x: 200, y: 170 }, 6, layer));
  for (let i = 0; i < 8; i++) e.push(circle({ x: 60 + i * 10, y: 100 }, 0.75, layer));
  return makeDoc(e, [{ name: layer }]);
}

/** A floor plan: `n` wall lines on layer WALLS that end freely (doors, stubs), as in any architectural drawing. */
export function floorPlan(n = 300): CadDocument {
  const e: CadEntity[] = [];
  for (let i = 0; i < n; i++) {
    const x = (i % 30) * 1000, y = Math.floor(i / 30) * 1000;
    e.push(line({ x, y }, { x: x + 700, y }, 'WALLS'));
  }
  return makeDoc(e, [{ name: 'WALLS' }]);
}
