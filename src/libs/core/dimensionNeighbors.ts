import { dist, midpoint, polarPoint, type Point2D } from '@geom/index';
import { isEntityVisible } from './colors';
import { estimateTextWidth, TEXT_LINE_PITCH } from './textMetrics';
import type { CadDocument, CadEntity, DimensionEntity, DimStyle } from './types';

/**
 * Automatic placement of narrow straight (linear/aligned) dimension values when neighbors sit beside them
 * (maal-naboer-01).
 *
 * Invariants:
 * - Isolated narrow dimensions keep their exact single-dimension placement.
 * - User-moved values (`dim.userTextPos`) are never moved automatically; nearby auto-outside values avoid them.
 * - Placement depends purely on world-space geometry (never zoom, never entity creation order, never entity IDs),
 *   so Canvas2D, sheet viewports, PDF, SVG, DXF, DWG, and save/reopen match 1:1.
 * - Cached per `entities` array reference via WeakMap so panning/zooming on 3,000+ dimensions is O(1) per frame.
 */

export interface StraightNeighborLayout {
  textPoint: Point2D;
  extraLines?: Array<[Point2D, Point2D]>;
  arrowsOutside?: boolean;
  dimLineHidden?: boolean;
}

export interface BaseDimensionInfo {
  label: string;
  dimLineStart: Point2D;
  dimLineEnd: Point2D;
  ext1Start?: Point2D;
  ext1End?: Point2D;
  ext2Start?: Point2D;
  ext2End?: Point2D;
  textPoint: Point2D;
  textAngle: number;
  arc?: { center: Point2D; radius: number; startAngle: number; endAngle: number };
  jogPath?: Point2D[];
  extraLines?: Array<[Point2D, Point2D]>;
  arrowsOutside?: boolean;
  dimLineHidden?: boolean;
}

export interface NeighborResolverHelpers {
  resolveDimStyle: (dim: DimensionEntity, doc: CadDocument) => DimStyle;
  computeBase: (dim: DimensionEntity, doc: CadDocument) => BaseDimensionInfo;
  computeTextPos: (g: Pick<BaseDimensionInfo, 'textPoint' | 'textAngle'>, textHeight: number) => Point2D;
  wrapLabel: (label: string, wrapWidthWorld: number | undefined, textHeightWorld: number) => string[];
  labelWidth: (label: string, ds: DimStyle, sc: number) => number;
}

const DIM_TEXT_MIDDLE = 0.7;
const DIM_TEXT_GAP = 0.25;

interface ObbObstacle {
  cx: number;
  cy: number;
  ux: number;
  uy: number;
  hw: number;
  hh: number;
  baseX: number;
  baseY: number;
  auditHw: number;
  auditHh: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  owner: number;
  kind: 'text' | 'arrow';
}

interface SegObstacle {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  owner: number;
  kind: 'ext' | 'dimline' | 'extra';
}

interface CandidateDim {
  owner: number;
  dim: DimensionEntity;
  ds: DimStyle;
  sc: number;
  h: number;
  asz: number;
  gap: number;
  tw: number;
  visW: number;
  visH: number;
  extExt: number;
  dStart: Point2D;
  dEnd: Point2D;
  mid: Point2D;
  len: number;
  line: Point2D;
  u: Point2D;
  n: Point2D;
  textAngle: number;
  arrowsOut: boolean;
  move: 0 | 1 | 2;
  prefN: 1 | -1;
  label: string;
  base: BaseDimensionInfo;
  sortKey: [number, number, number, number, number, number, number, string];
}

interface CacheEntry {
  len: number;
  dimStyle: DimStyle;
  th: number;
  asz: number;
  sc: number;
  extExt: number;
  textMove: number;
  fit: number;
  textInside: boolean;
  lineInside: boolean;
  styleSig: string;
  dimStyles: CadDocument['dimStyles'];
  layers: CadDocument['layers'];
  layerVisSig: string;
  entitySet: Set<CadEntity>;
  overrides: Map<DimensionEntity, StraightNeighborLayout>;
}

const spaceCache = new WeakMap<readonly CadEntity[], CacheEntry>();

function styleSignature(ds: DimStyle, dimStyles: CadDocument['dimStyles']): string {
  let s = `${ds.name}|${ds.textHeight}|${ds.arrowSize}|${ds.scale}|${ds.extOffset}|${ds.extExtend}|${ds.precision}|${ds.unitSuffix}|${ds.tickStyle}|${ds.textMove ?? 0}|${ds.fit ?? 3}|${ds.textInside ? 1 : 0}|${ds.lineInside === false ? 0 : 1}|${ds.multilineWrapWidth ?? 0}`;
  if (dimStyles && dimStyles.length > 1) {
    for (let i = 0; i < dimStyles.length; i++) {
      const st = dimStyles[i];
      if (st === ds) continue;
      s += `;${st.name}|${st.textHeight}|${st.arrowSize}|${st.scale}|${st.textMove ?? 0}|${st.fit ?? 3}|${st.textInside ? 1 : 0}|${st.lineInside === false ? 0 : 1}`;
    }
  }
  return s;
}

function layerVisSignature(layers: CadDocument['layers']): string {
  let s = '';
  for (let i = 0; i < layers.length; i++) {
    const l = layers[i];
    if (!l.visible || l.frozen) s += `${l.name.toLowerCase()}:${l.visible ? 1 : 0}${l.frozen ? 1 : 0};`;
  }
  return s;
}

function makeObb(
  cx: number,
  cy: number,
  ux: number,
  uy: number,
  hw: number,
  hh: number,
  owner: number,
  kind: 'text' | 'arrow',
  baseX = cx,
  baseY = cy,
  auditHw = hw,
  auditHh = hh,
): ObbObstacle {
  const aux = Math.abs(ux);
  const auy = Math.abs(uy);
  const ex = aux * hw + auy * hh;
  const ey = auy * hw + aux * hh;
  const aex = aux * auditHw + auy * auditHh;
  const aey = auy * auditHw + aux * auditHh;
  return {
    cx,
    cy,
    ux,
    uy,
    hw,
    hh,
    baseX,
    baseY,
    auditHw,
    auditHh,
    minX: Math.min(cx - ex, baseX - aex),
    minY: Math.min(cy - ey, baseY - aey),
    maxX: Math.max(cx + ex, baseX + aex),
    maxY: Math.max(cy + ey, baseY + aey),
    owner,
    kind,
  };
}

function makeSeg(x1: number, y1: number, x2: number, y2: number, owner: number, kind: 'ext' | 'dimline' | 'extra'): SegObstacle {
  return {
    x1,
    y1,
    x2,
    y2,
    minX: x1 < x2 ? x1 : x2,
    minY: y1 < y2 ? y1 : y2,
    maxX: x1 > x2 ? x1 : x2,
    maxY: y1 > y2 ? y1 : y2,
    owner,
    kind,
  };
}

function satOverlaps(
  acx: number,
  acy: number,
  aux: number,
  auy: number,
  ahw: number,
  ahh: number,
  bcx: number,
  bcy: number,
  bux: number,
  buy: number,
  bhw: number,
  bhh: number,
): boolean {
  const dx = bcx - acx;
  const dy = bcy - acy;
  // Axis 1: a.u
  if (Math.abs(dx * aux + dy * auy) >= ahw + bhw * Math.abs(bux * aux + buy * auy) + bhh * Math.abs(-buy * aux + bux * auy) - 1e-7) return false;
  // Axis 2: a.n
  if (Math.abs(dx * -auy + dy * aux) >= ahh + bhw * Math.abs(bux * -auy + buy * aux) + bhh * Math.abs(buy * auy + bux * aux) - 1e-7) return false;
  // Axis 3: b.u
  if (Math.abs(dx * bux + dy * buy) >= bhw + ahw * Math.abs(aux * bux + auy * buy) + ahh * Math.abs(-auy * bux + aux * buy) - 1e-7) return false;
  // Axis 4: b.n
  if (Math.abs(dx * -buy + dy * bux) >= bhh + ahw * Math.abs(aux * -buy + auy * bux) + ahh * Math.abs(auy * buy + aux * bux) - 1e-7) return false;
  return true;
}

function obbOverlapsObb(a: ObbObstacle, b: ObbObstacle, pad = 0): boolean {
  if (a.maxX + pad < b.minX || b.maxX + pad < a.minX || a.maxY + pad < b.minY || b.maxY + pad < a.minY) return false;
  if (satOverlaps(a.cx, a.cy, a.ux, a.uy, a.hw + pad, a.hh + pad, b.cx, b.cy, b.ux, b.uy, b.hw, b.hh)) return true;
  // For text-vs-text, also respect the exact Pre-Export Check envelope (`v4BlockAndDataOps.ts`)
  // so staggered/multi-tier auto-lifted labels never trigger false-positive overlap warnings.
  if (a.kind === 'text' && b.kind === 'text') {
    return satOverlaps(a.baseX, a.baseY, a.ux, a.uy, a.auditHw, a.auditHh, b.baseX, b.baseY, b.ux, b.uy, b.auditHw, b.auditHh);
  }
  return false;
}

function segIntersectsObb(x1: number, y1: number, x2: number, y2: number, box: ObbObstacle, pad = 0): boolean {
  const sMinX = x1 < x2 ? x1 : x2;
  const sMaxX = x1 > x2 ? x1 : x2;
  const sMinY = y1 < y2 ? y1 : y2;
  const sMaxY = y1 > y2 ? y1 : y2;
  if (sMaxX + pad < box.minX || sMinX - pad > box.maxX || sMaxY + pad < box.minY || sMinY - pad > box.maxY) return false;
  const lx1 = (x1 - box.cx) * box.ux + (y1 - box.cy) * box.uy;
  const ly1 = (x1 - box.cx) * -box.uy + (y1 - box.cy) * box.ux;
  const lx2 = (x2 - box.cx) * box.ux + (y2 - box.cy) * box.uy;
  const ly2 = (x2 - box.cx) * -box.uy + (y2 - box.cy) * box.ux;
  const dx = lx2 - lx1;
  const dy = ly2 - ly1;
  let t0 = 0;
  let t1 = 1;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-12) return q >= 0;
    const r = q / p;
    if (p < 0) {
      if (r > t1) return false;
      if (r > t0) t0 = r;
    } else {
      if (r < t0) return false;
      if (r < t1) t1 = r;
    }
    return true;
  };
  const hw = box.hw + pad;
  const hh = box.hh + pad;
  return clip(-dx, lx1 + hw) && clip(dx, hw - lx1) && clip(-dy, ly1 + hh) && clip(dy, hh - ly1) && t0 <= t1;
}

function segsIntersect(ax1: number, ay1: number, ax2: number, ay2: number, bx1: number, by1: number, bx2: number, by2: number, eps = 1e-7): boolean {
  if (Math.max(ax1, ax2) + eps < Math.min(bx1, bx2) || Math.max(bx1, bx2) + eps < Math.min(ax1, ax2)) return false;
  if (Math.max(ay1, ay2) + eps < Math.min(by1, by2) || Math.max(by1, by2) + eps < Math.min(ay1, ay2)) return false;
  const dax = ax2 - ax1;
  const day = ay2 - ay1;
  const dbx = bx2 - bx1;
  const dby = by2 - by1;
  const cross = dax * dby - day * dbx;
  const c1 = (bx1 - ax1) * day - (by1 - ay1) * dax;
  const c2 = (bx2 - ax1) * day - (by2 - ay1) * dax;
  if (Math.abs(cross) <= 1e-9 * (Math.hypot(dax, day) * Math.hypot(dbx, dby) + 1)) {
    // Collinear or near-collinear: check perpendicular distance and 1D interval overlap
    const lenA = Math.hypot(dax, day);
    if (lenA <= 1e-9) return false;
    if (Math.abs(c1) / lenA > eps * 100 && Math.abs(c2) / lenA > eps * 100) return false;
    const ux = dax / lenA;
    const uy = day / lenA;
    const t1 = (bx1 - ax1) * ux + (by1 - ay1) * uy;
    const t2 = (bx2 - ax1) * ux + (by2 - ay1) * uy;
    return Math.max(t1, t2) >= -eps && Math.min(t1, t2) <= lenA + eps;
  }
  const t = ((bx1 - ax1) * dby - (by1 - ay1) * dbx) / cross;
  const u = ((bx1 - ax1) * day - (by1 - ay1) * dax) / cross;
  return t >= -eps && t <= 1 + eps && u >= -eps && u <= 1 + eps;
}

class SpatialGrid {
  private readonly invCell: number;
  private readonly obbCells = new Map<number, number[]>();
  private readonly segCells = new Map<number, number[]>();
  private readonly oversizedObbs: number[] = [];
  private readonly oversizedSegs: number[] = [];
  readonly obbs: ObbObstacle[] = [];
  readonly segs: SegObstacle[] = [];
  private obbStamp: Int32Array = new Int32Array(256);
  private segStamp: Int32Array = new Int32Array(256);
  private stamp = 0;

  constructor(cellSize: number, initialCap = 256) {
    this.invCell = 1 / Math.max(1e-3, cellSize);
    this.obbStamp = new Int32Array(initialCap);
    this.segStamp = new Int32Array(initialCap);
  }

  private key(gx: number, gy: number): number {
    return (gx + 1048576) * 2097152 + (gy + 1048576);
  }

  addObb(obb: ObbObstacle): void {
    const idx = this.obbs.length;
    this.obbs.push(obb);
    if (idx >= this.obbStamp.length) {
      const next = new Int32Array(this.obbStamp.length * 2);
      next.set(this.obbStamp);
      this.obbStamp = next;
    }
    const x0 = Math.floor(obb.minX * this.invCell);
    const y0 = Math.floor(obb.minY * this.invCell);
    const x1 = Math.floor(obb.maxX * this.invCell);
    const y1 = Math.floor(obb.maxY * this.invCell);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64 || Math.abs(x0) >= 1000000 || Math.abs(y0) >= 1000000 || Math.abs(x1) >= 1000000 || Math.abs(y1) >= 1000000) {
      this.oversizedObbs.push(idx);
      return;
    }
    for (let gx = x0; gx <= x1; gx++) {
      for (let gy = y0; gy <= y1; gy++) {
        const k = this.key(gx, gy);
        let list = this.obbCells.get(k);
        if (!list) {
          list = [];
          this.obbCells.set(k, list);
        }
        list.push(idx);
      }
    }
  }

  addSeg(seg: SegObstacle): void {
    const idx = this.segs.length;
    this.segs.push(seg);
    if (idx >= this.segStamp.length) {
      const next = new Int32Array(this.segStamp.length * 2);
      next.set(this.segStamp);
      this.segStamp = next;
    }
    const x0 = Math.floor(seg.minX * this.invCell);
    const y0 = Math.floor(seg.minY * this.invCell);
    const x1 = Math.floor(seg.maxX * this.invCell);
    const y1 = Math.floor(seg.maxY * this.invCell);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 64 || Math.abs(x0) >= 1000000 || Math.abs(y0) >= 1000000 || Math.abs(x1) >= 1000000 || Math.abs(y1) >= 1000000) {
      this.oversizedSegs.push(idx);
      return;
    }
    for (let gx = x0; gx <= x1; gx++) {
      for (let gy = y0; gy <= y1; gy++) {
        const k = this.key(gx, gy);
        let list = this.segCells.get(k);
        if (!list) {
          list = [];
          this.segCells.set(k, list);
        }
        list.push(idx);
      }
    }
  }

  queryObbs(minX: number, minY: number, maxX: number, maxY: number, owner: number, visitor: (obb: ObbObstacle) => boolean): boolean {
    const s = ++this.stamp;
    for (let i = 0; i < this.oversizedObbs.length; i++) {
      const idx = this.oversizedObbs[i];
      const o = this.obbs[idx];
      if (o.owner !== owner && o.maxX >= minX && o.minX <= maxX && o.maxY >= minY && o.minY <= maxY) {
        if (visitor(o)) return true;
      }
    }
    const x0 = Math.floor(minX * this.invCell);
    const y0 = Math.floor(minY * this.invCell);
    const x1 = Math.floor(maxX * this.invCell);
    const y1 = Math.floor(maxY * this.invCell);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 256 || Math.abs(x0) >= 1000000 || Math.abs(y0) >= 1000000 || Math.abs(x1) >= 1000000 || Math.abs(y1) >= 1000000) {
      for (let i = 0; i < this.obbs.length; i++) {
        const o = this.obbs[i];
        if (o.owner !== owner && o.maxX >= minX && o.minX <= maxX && o.maxY >= minY && o.minY <= maxY) {
          if (visitor(o)) return true;
        }
      }
      return false;
    }
    for (let gx = x0; gx <= x1; gx++) {
      for (let gy = y0; gy <= y1; gy++) {
        const list = this.obbCells.get(this.key(gx, gy));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const idx = list[i];
          if (this.obbStamp[idx] === s) continue;
          this.obbStamp[idx] = s;
          const o = this.obbs[idx];
          if (o.owner !== owner && o.maxX >= minX && o.minX <= maxX && o.maxY >= minY && o.minY <= maxY) {
            if (visitor(o)) return true;
          }
        }
      }
    }
    return false;
  }

  querySegs(minX: number, minY: number, maxX: number, maxY: number, owner: number, visitor: (seg: SegObstacle) => boolean): boolean {
    const s = ++this.stamp;
    for (let i = 0; i < this.oversizedSegs.length; i++) {
      const idx = this.oversizedSegs[i];
      const seg = this.segs[idx];
      if (seg.owner !== owner && seg.maxX >= minX && seg.minX <= maxX && seg.maxY >= minY && seg.minY <= maxY) {
        if (visitor(seg)) return true;
      }
    }
    const x0 = Math.floor(minX * this.invCell);
    const y0 = Math.floor(minY * this.invCell);
    const x1 = Math.floor(maxX * this.invCell);
    const y1 = Math.floor(maxY * this.invCell);
    if ((x1 - x0 + 1) * (y1 - y0 + 1) > 256 || Math.abs(x0) >= 1000000 || Math.abs(y0) >= 1000000 || Math.abs(x1) >= 1000000 || Math.abs(y1) >= 1000000) {
      for (let i = 0; i < this.segs.length; i++) {
        const seg = this.segs[i];
        if (seg.owner !== owner && seg.maxX >= minX && seg.minX <= maxX && seg.maxY >= minY && seg.minY <= maxY) {
          if (visitor(seg)) return true;
        }
      }
      return false;
    }
    for (let gx = x0; gx <= x1; gx++) {
      for (let gy = y0; gy <= y1; gy++) {
        const list = this.segCells.get(this.key(gx, gy));
        if (!list) continue;
        for (let i = 0; i < list.length; i++) {
          const idx = list[i];
          if (this.segStamp[idx] === s) continue;
          this.segStamp[idx] = s;
          const seg = this.segs[idx];
          if (seg.owner !== owner && seg.maxX >= minX && seg.minX <= maxX && seg.maxY >= minY && seg.minY <= maxY) {
            if (visitor(seg)) return true;
          }
        }
      }
    }
    return false;
  }
}

function visualTextDimensions(label: string, ds: DimStyle, sc: number, helpers: NeighborResolverHelpers): { visW: number; visH: number } {
  const h = Math.max(1e-6, ds.textHeight * sc);
  const rows = helpers.wrapLabel(label, (ds.multilineWrapWidth || 0) * sc, h);
  let maxEst = 0;
  for (let i = 0; i < rows.length; i++) {
    const ew = estimateTextWidth(rows[i], h);
    if (ew > maxEst) maxEst = ew;
  }
  const tw = helpers.labelWidth(label, ds, sc);
  const visW = Math.max(tw, maxEst) + 0.15 * h;
  const visH = h * (1.08 + (rows.length - 1) * TEXT_LINE_PITCH);
  return { visW, visH };
}

function buildTextObb(
  textPoint: Point2D,
  textAngle: number,
  h: number,
  visW: number,
  visH: number,
  labelLen: number,
  owner: number,
  helpers: NeighborResolverHelpers,
): ObbObstacle {
  const base = helpers.computeTextPos({ textPoint, textAngle }, h);
  const ux = Math.cos(textAngle);
  const uy = Math.sin(textAngle);
  const nx = -uy;
  const ny = ux;
  // Center of visual lettering box above baseline (baseline at 0, cap top at ~1.05h + multiline stack)
  const centerUp = visH * 0.5 - 0.04 * h;
  // Match `v4BlockAndDataOps.ts` Pre-Export Check envelope with small rounding margin
  const auditHw = h * Math.max(3.5, Math.max(3, labelLen) * 0.9) * 0.5 + 0.04 * h;
  const auditHh = h * 1.75 * 0.5 + 0.04 * h;
  return makeObb(
    base.x + nx * centerUp,
    base.y + ny * centerUp,
    ux,
    uy,
    visW * 0.5,
    visH * 0.5,
    owner,
    'text',
    base.x,
    base.y,
    auditHw,
    auditHh,
  );
}

function isAutoStraightTextOut(dim: DimensionEntity, ds: DimStyle, sc: number, dStart: Point2D, dEnd: Point2D, label: string, helpers: NeighborResolverHelpers): boolean {
  if (dim.userTextPos) return false;
  if (dim.dimType !== 'linear' && dim.dimType !== 'aligned') return false;
  if (ds.textInside) return false;
  const h = ds.textHeight * sc;
  if (!(h > 0)) return false;
  const asz = ds.arrowSize * sc;
  const gap = h * DIM_TEXT_GAP;
  const len = dist(dStart, dEnd);
  const arrows = ds.tickStyle === 'arrow' && asz > 1e-9 && len > 1e-9;
  const arrowsFit = !arrows || len >= 2 * asz + 2 * gap - 1e-9;
  const tw = helpers.labelWidth(label, ds, sc);
  const textFits = tw <= len + 1e-9;
  if (arrowsFit && textFits) return false;
  const fit = ds.fit ?? 3;
  if (fit === 0 || fit === 2) return true;
  if (fit === 1) return !textFits;
  return !textFits;
}

function addArrowObstacles(grid: SpatialGrid, dim: DimensionEntity, g: BaseDimensionInfo, ds: DimStyle, sc: number, owner: number): void {
  const asz = ds.arrowSize * sc;
  if (!(asz > 1e-5) || dim.dimType === 'ordinate') return;
  if (g.arc) {
    const tips = [
      polarPoint(g.arc.center, g.arc.radius, g.arc.startAngle),
      polarPoint(g.arc.center, g.arc.radius, g.arc.endAngle),
    ];
    for (const tip of tips) grid.addObb(makeObb(tip.x, tip.y, 1, 0, asz * 0.6, asz * 0.6, owner, 'arrow'));
    return;
  }
  const len = dist(g.dimLineStart, g.dimLineEnd);
  if (!(len > 1e-5)) return;
  const ux = (g.dimLineEnd.x - g.dimLineStart.x) / len;
  const uy = (g.dimLineEnd.y - g.dimLineStart.y) / len;
  const hw = asz * 0.5;
  const hh = asz * 0.32;
  if (dim.dimType === 'radius' || dim.dimType === 'jogged') {
    const cx = g.dimLineEnd.x - ux * hw;
    const cy = g.dimLineEnd.y - uy * hw;
    grid.addObb(makeObb(cx, cy, ux, uy, hw, hh, owner, 'arrow'));
    return;
  }
  if (g.arrowsOutside) {
    grid.addObb(makeObb(g.dimLineStart.x - ux * hw, g.dimLineStart.y - uy * hw, ux, uy, hw, hh, owner, 'arrow'));
    grid.addObb(makeObb(g.dimLineEnd.x + ux * hw, g.dimLineEnd.y + uy * hw, ux, uy, hw, hh, owner, 'arrow'));
  } else {
    grid.addObb(makeObb(g.dimLineStart.x + ux * hw, g.dimLineStart.y + uy * hw, ux, uy, hw, hh, owner, 'arrow'));
    grid.addObb(makeObb(g.dimLineEnd.x - ux * hw, g.dimLineEnd.y - uy * hw, ux, uy, hw, hh, owner, 'arrow'));
  }
}

function addBaseFrameObstacles(grid: SpatialGrid, dim: DimensionEntity, g: BaseDimensionInfo, ds: DimStyle, sc: number, owner: number): void {
  if (g.ext1Start && g.ext1End) grid.addSeg(makeSeg(g.ext1Start.x, g.ext1Start.y, g.ext1End.x, g.ext1End.y, owner, 'ext'));
  if (g.ext2Start && g.ext2End) grid.addSeg(makeSeg(g.ext2Start.x, g.ext2Start.y, g.ext2End.x, g.ext2End.y, owner, 'ext'));
  if (g.arc) {
    const { center, radius, startAngle, endAngle } = g.arc;
    let sweep = endAngle - startAngle;
    while (sweep < 0) sweep += Math.PI * 2;
    const steps = 6;
    let prev = polarPoint(center, radius, startAngle);
    for (let k = 1; k <= steps; k++) {
      const next = polarPoint(center, radius, startAngle + (sweep * k) / steps);
      grid.addSeg(makeSeg(prev.x, prev.y, next.x, next.y, owner, 'dimline'));
      prev = next;
    }
  } else if (g.jogPath && g.jogPath.length >= 2) {
    for (let k = 0; k < g.jogPath.length - 1; k++) {
      grid.addSeg(makeSeg(g.jogPath[k].x, g.jogPath[k].y, g.jogPath[k + 1].x, g.jogPath[k + 1].y, owner, 'dimline'));
    }
  } else if (!g.dimLineHidden && dist(g.dimLineStart, g.dimLineEnd) > 1e-9) {
    grid.addSeg(makeSeg(g.dimLineStart.x, g.dimLineStart.y, g.dimLineEnd.x, g.dimLineEnd.y, owner, 'dimline'));
  }
  addArrowObstacles(grid, dim, g, ds, sc, owner);
}

function buildInlinePlacement(
  c: CandidateDim,
  side: 1 | -1,
  helpers: NeighborResolverHelpers,
): { layout: StraightNeighborLayout; textObb: ObbObstacle; corridor: [Point2D, Point2D]; extraSegs: Array<[Point2D, Point2D]> } {
  const { dStart, dEnd, len, line, asz, tw, arrowsOut, h, visW, visH, owner, ds } = c;
  const at = (t: number): Point2D => ({ x: dStart.x + line.x * t, y: dStart.y + line.y * t });
  const t = side === 1
    ? len + (arrowsOut ? 2 * asz : asz) + tw * 0.5
    : -(arrowsOut ? 2 * asz : asz) - tw * 0.5;
  const textPoint = at(t);
  const lo = t - tw * 0.5;
  const hi = t + tw * 0.5;
  const extra: Array<[Point2D, Point2D]> = [];
  if (side === 1) {
    extra.push([arrowsOut ? at(len + asz) : dEnd, at(hi)]);
  } else {
    extra.push([arrowsOut ? at(-asz) : dStart, at(lo)]);
  }
  if (arrowsOut) {
    const covered = (p: Point2D) => extra.some(([a]) => dist(a, p) < 1e-9);
    if (!covered(at(-asz))) extra.unshift([at(-asz), at(-2 * asz)]);
    if (!covered(at(len + asz))) extra.splice(1, 0, [at(len + asz), at(len + 2 * asz)]);
  }
  const eps = Math.max(1e-3, Math.min(0.05 * h, 0.05 * Math.max(len, 1e-3)));
  const corridor: [Point2D, Point2D] = side === 1
    ? [at(len + eps), at(hi + (visW - tw) * 0.5)]
    : [at(-eps), at(lo - (visW - tw) * 0.5)];
  const textObb = buildTextObb(textPoint, c.textAngle, h, visW, visH, c.label.length, owner, helpers);
  const layout: StraightNeighborLayout = {
    textPoint,
    ...(extra.length ? { extraLines: extra } : {}),
    ...(arrowsOut ? { arrowsOutside: true } : {}),
    ...(arrowsOut && ds.lineInside === false ? { dimLineHidden: true } : {}),
  };
  return { layout, textObb, corridor, extraSegs: extra };
}

function buildLiftedPlacement(
  c: CandidateDim,
  endPt: Point2D,
  side: 1 | -1,
  withLeaderLine: boolean,
  helpers: NeighborResolverHelpers,
): { layout: StraightNeighborLayout; textObb: ObbObstacle; leaderSeg?: [Point2D, Point2D]; landingSeg?: [Point2D, Point2D]; extraSegs: Array<[Point2D, Point2D]> } {
  const { dStart, len, line, mid, u, n, asz, tw, arrowsOut, h, visW, visH, owner, ds } = c;
  const at = (t: number): Point2D => ({ x: dStart.x + line.x * t, y: dStart.y + line.y * t });
  const extra: Array<[Point2D, Point2D]> = [];
  let textPoint: Point2D;
  let leaderSeg: [Point2D, Point2D] | undefined;
  let landingSeg: [Point2D, Point2D] | undefined;
  if (withLeaderLine) {
    const landingEnd: Point2D = { x: endPt.x + u.x * side * tw, y: endPt.y + u.y * side * tw };
    leaderSeg = [mid, endPt];
    landingSeg = [endPt, landingEnd];
    extra.push(leaderSeg, landingSeg);
    textPoint = { x: endPt.x + u.x * side * tw * 0.5, y: endPt.y + u.y * side * tw * 0.5 };
  } else {
    textPoint = { x: endPt.x - n.x * h * DIM_TEXT_MIDDLE, y: endPt.y - n.y * h * DIM_TEXT_MIDDLE };
  }
  if (arrowsOut) {
    extra.unshift([at(-asz), at(-2 * asz)]);
    extra.splice(1, 0, [at(len + asz), at(len + 2 * asz)]);
  }
  const textObb = buildTextObb(textPoint, c.textAngle, h, visW, visH, c.label.length, owner, helpers);
  const layout: StraightNeighborLayout = {
    textPoint,
    ...(extra.length ? { extraLines: extra } : {}),
    ...(arrowsOut ? { arrowsOutside: true } : {}),
    ...(arrowsOut && ds.lineInside === false ? { dimLineHidden: true } : {}),
  };
  return { layout, textObb, leaderSeg, landingSeg, extraSegs: extra };
}

function textBoxHitsGrid(grid: SpatialGrid, box: ObbObstacle, pad: number): boolean {
  const minX = box.minX - pad;
  const minY = box.minY - pad;
  const maxX = box.maxX + pad;
  const maxY = box.maxY + pad;
  if (grid.queryObbs(minX, minY, maxX, maxY, box.owner, (o) => obbOverlapsObb(box, o, pad))) return true;
  if (grid.querySegs(minX, minY, maxX, maxY, box.owner, (seg) => segIntersectsObb(seg.x1, seg.y1, seg.x2, seg.y2, box, pad))) return true;
  return false;
}

function corridorHitsGrid(grid: SpatialGrid, a: Point2D, b: Point2D, owner: number): boolean {
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x, b.x);
  const maxY = Math.max(a.y, b.y);
  if (grid.queryObbs(minX, minY, maxX, maxY, owner, (o) => segIntersectsObb(a.x, a.y, b.x, b.y, o, 0))) return true;
  if (grid.querySegs(minX, minY, maxX, maxY, owner, (seg) => segsIntersect(a.x, a.y, b.x, b.y, seg.x1, seg.y1, seg.x2, seg.y2))) return true;
  return false;
}

function leaderHitsTextOrArrow(grid: SpatialGrid, a: Point2D, b: Point2D, owner: number, checkArrows: boolean): boolean {
  // Nudge start point slightly away from mid so a shared boundary right at mid doesn't false-trigger.
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l = Math.hypot(dx, dy);
  const eps = l > 1e-6 ? Math.min(0.02, 1e-3 / l) : 0;
  const sx = a.x + dx * eps;
  const sy = a.y + dy * eps;
  const minX = Math.min(sx, b.x);
  const minY = Math.min(sy, b.y);
  const maxX = Math.max(sx, b.x);
  const maxY = Math.max(sy, b.y);
  return grid.queryObbs(minX, minY, maxX, maxY, owner, (o) =>
    (o.kind === 'text' || (checkArrows && o.kind === 'arrow')) && segIntersectsObb(sx, sy, b.x, b.y, o, 0),
  );
}

function leaderCrossesNeighborStroke(grid: SpatialGrid, a: Point2D, b: Point2D, owner: number): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l = Math.hypot(dx, dy);
  const eps = l > 1e-6 ? Math.min(0.05, 1e-3 / l) : 0;
  const sx = a.x + dx * eps;
  const sy = a.y + dy * eps;
  const minX = Math.min(sx, b.x);
  const minY = Math.min(sy, b.y);
  const maxX = Math.max(sx, b.x);
  const maxY = Math.max(sy, b.y);
  if (grid.queryObbs(minX, minY, maxX, maxY, owner, (o) => o.kind === 'arrow' && segIntersectsObb(sx, sy, b.x, b.y, o, 0))) return true;
  return grid.querySegs(minX, minY, maxX, maxY, owner, (seg) => segsIntersect(sx, sy, b.x, b.y, seg.x1, seg.y1, seg.x2, seg.y2));
}

function compareSortKeys(a: CandidateDim['sortKey'], b: CandidateDim['sortKey']): number {
  for (let i = 0; i < 7; i++) {
    const diff = (a[i] as number) - (b[i] as number);
    if (diff !== 0) return diff;
  }
  return a[7] < b[7] ? -1 : a[7] > b[7] ? 1 : 0;
}

function layoutsMatch(a: StraightNeighborLayout, base: BaseDimensionInfo): boolean {
  if (Math.abs(a.textPoint.x - base.textPoint.x) > 1e-6 || Math.abs(a.textPoint.y - base.textPoint.y) > 1e-6) return false;
  const al = a.extraLines ?? [];
  const bl = base.extraLines ?? [];
  if (al.length !== bl.length) return false;
  for (let i = 0; i < al.length; i++) {
    if (dist(al[i][0], bl[i][0]) > 1e-6 || dist(al[i][1], bl[i][1]) > 1e-6) return false;
  }
  return true;
}

function solveSpace(entities: readonly CadEntity[], doc: CadDocument, helpers: NeighborResolverHelpers): Map<DimensionEntity, StraightNeighborLayout> {
  const overrides = new Map<DimensionEntity, StraightNeighborLayout>();
  const visibleDims: Array<{ dim: DimensionEntity; ds: DimStyle; sc: number; base: BaseDimensionInfo; isAuto: boolean }> = [];
  let autoCount = 0;

  for (let i = 0; i < entities.length; i++) {
    const e = entities[i];
    if (e.type !== 'dimension') continue;
    if (!isEntityVisible(e, doc)) continue;
    const ds = helpers.resolveDimStyle(e, doc);
    const sc = e.dimScale ?? ds.scale ?? 1;
    const base = helpers.computeBase(e, doc);
    const isAuto = isAutoStraightTextOut(e, ds, sc, base.dimLineStart, base.dimLineEnd, base.label, helpers);
    visibleDims.push({ dim: e, ds, sc, base, isAuto });
    if (isAuto) autoCount++;
  }

  // Fast exit: no neighbors or no auto-outside straight dimensions -> zero extra work.
  if (visibleDims.length < 2 || autoCount === 0) return overrides;

  // Estimate cell size from candidate dimensions so spatial queries stay O(1).
  const scales: number[] = [];
  const candidates: CandidateDim[] = [];
  const isCandidate = new Uint8Array(visibleDims.length);

  // Exclude exact coincident duplicate dimensions (identical dimLineStart & dimLineEnd) from
  // automatic side-by-side separation so Pre-Export Check ("Space them out") still detects stacked duplicates.
  const sameSegment = (a: BaseDimensionInfo, b: BaseDimensionInfo) =>
    (dist(a.dimLineStart, b.dimLineStart) < 1e-3 && dist(a.dimLineEnd, b.dimLineEnd) < 1e-3) ||
    (dist(a.dimLineStart, b.dimLineEnd) < 1e-3 && dist(a.dimLineEnd, b.dimLineStart) < 1e-3);
  const segCounts = new Map<string, number>();
  const segKey = (g: BaseDimensionInfo) => {
    const a = g.dimLineStart;
    const b = g.dimLineEnd;
    const [p, q] = (a.x < b.x - 1e-3 || (Math.abs(a.x - b.x) <= 1e-3 && a.y <= b.y)) ? [a, b] : [b, a];
    return `${Math.round(p.x * 1e2)},${Math.round(p.y * 1e2)}:${Math.round(q.x * 1e2)},${Math.round(q.y * 1e2)}`;
  };
  for (let i = 0; i < visibleDims.length; i++) {
    if (!visibleDims[i].isAuto) continue;
    const k = segKey(visibleDims[i].base);
    segCounts.set(k, (segCounts.get(k) ?? 0) + 1);
  }

  for (let i = 0; i < visibleDims.length; i++) {
    const { dim, ds, sc, base, isAuto } = visibleDims[i];
    if (!isAuto) continue;
    if ((segCounts.get(segKey(base)) ?? 0) > 1) {
      let dup = false;
      for (let j = 0; j < visibleDims.length; j++) {
        if (i !== j && visibleDims[j].isAuto && sameSegment(base, visibleDims[j].base)) {
          dup = true;
          break;
        }
      }
      if (dup) continue;
    }
    isCandidate[i] = 1;
    const h = ds.textHeight * sc;
    const asz = ds.arrowSize * sc;
    const tw = helpers.labelWidth(base.label, ds, sc);
    const { visW, visH } = visualTextDimensions(base.label, ds, sc, helpers);
    const dStart = base.dimLineStart;
    const dEnd = base.dimLineEnd;
    const len = dist(dStart, dEnd);
    const mid = midpoint(dStart, dEnd);
    const line = len > 1e-9 ? { x: (dEnd.x - dStart.x) / len, y: (dEnd.y - dStart.y) / len } : { x: Math.cos(base.textAngle), y: Math.sin(base.textAngle) };
    const u = { x: Math.cos(base.textAngle), y: Math.sin(base.textAngle) };
    const n = { x: -u.y, y: u.x };
    const extDirN =
      ((dStart.x - dim.p1.x) * n.x + (dStart.y - dim.p1.y) * n.y) +
      ((dEnd.x - dim.p2.x) * n.x + (dEnd.y - dim.p2.y) * n.y);
    const prefN: 1 | -1 = extDirN < -1e-6 ? -1 : 1;
    const u1 = dStart.x * u.x + dStart.y * u.y;
    const u2 = dEnd.x * u.x + dEnd.y * u.y;
    const q = (v: number) => Math.round(v * 1e4);
    const sortKey: CandidateDim['sortKey'] = [
      q(base.textAngle),
      q(mid.x * n.x + mid.y * n.y),
      q(mid.x * u.x + mid.y * u.y),
      q(Math.min(u1, u2)),
      q(Math.max(u1, u2)),
      q(mid.x),
      q(mid.y),
      base.label,
    ];
    scales.push(Math.max(h * 3, tw, asz * 4, 1e-3));
    candidates.push({
      owner: i,
      dim,
      ds,
      sc,
      h,
      asz,
      gap: h * DIM_TEXT_GAP,
      tw,
      visW,
      visH,
      extExt: ds.extExtend * sc,
      dStart,
      dEnd,
      mid,
      len,
      line,
      u,
      n,
      textAngle: base.textAngle,
      arrowsOut: Boolean(base.arrowsOutside),
      move: ds.textMove ?? 0,
      prefN,
      label: base.label,
      base,
      sortKey,
    });
  }

  scales.sort((a, b) => a - b);
  const medianScale = scales[Math.floor(scales.length / 2)] ?? 10;
  const grid = new SpatialGrid(Math.max(1e-3, medianScale * 1.5), Math.max(256, visibleDims.length * 4));

  // Insert static geometry for every visible dimension (fixed labels + extraLines for non-candidates).
  for (let i = 0; i < visibleDims.length; i++) {
    const { dim, ds, sc, base } = visibleDims[i];
    addBaseFrameObstacles(grid, dim, base, ds, sc, i);
    if (!isCandidate[i]) {
      const h = ds.textHeight * sc;
      if (h > 0 && base.label) {
        const { visW, visH } = visualTextDimensions(base.label, ds, sc, helpers);
        grid.addObb(buildTextObb(base.textPoint, base.textAngle, h, visW, visH, base.label.length, i, helpers));
      }
      if (base.extraLines) {
        for (let k = 0; k < base.extraLines.length; k++) {
          const [p1, p2] = base.extraLines[k];
          grid.addSeg(makeSeg(p1.x, p1.y, p2.x, p2.y, i, 'extra'));
        }
      }
    }
  }

  // Sort candidates by purely geometric canonical key (strictly independent of creation order and IDs).
  candidates.sort((a, b) => compareSortKeys(a.sortKey, b.sortKey));

  const commit = (c: CandidateDim, layout: StraightNeighborLayout, textObb: ObbObstacle, extraSegs: Array<[Point2D, Point2D]>) => {
    grid.addObb(textObb);
    for (let k = 0; k < extraSegs.length; k++) {
      const [p1, p2] = extraSegs[k];
      grid.addSeg(makeSeg(p1.x, p1.y, p2.x, p2.y, c.owner, 'extra'));
    }
    if (!layoutsMatch(layout, c.base)) {
      overrides.set(c.dim, layout);
    }
  };

  const inlineFits = (c: CandidateDim, side: 1 | -1) => {
    const { dStart, len, line, asz, tw, arrowsOut, h, visW, visH, owner } = c;
    const t = side === 1
      ? len + (arrowsOut ? 2 * asz : asz) + tw * 0.5
      : -(arrowsOut ? 2 * asz : asz) - tw * 0.5;
    const textPoint: Point2D = { x: dStart.x + line.x * t, y: dStart.y + line.y * t };
    const textObb = buildTextObb(textPoint, c.textAngle, h, visW, visH, c.label.length, owner, helpers);
    const pad = 0.1 * h;
    if (textBoxHitsGrid(grid, textObb, pad)) return null;
    const eps = Math.max(1e-3, Math.min(0.05 * h, 0.05 * Math.max(len, 1e-3)));
    const endT = side === 1 ? t + tw * 0.5 + (visW - tw) * 0.5 : t - tw * 0.5 - (visW - tw) * 0.5;
    const cStart: Point2D = { x: dStart.x + line.x * (side === 1 ? len + eps : -eps), y: dStart.y + line.y * (side === 1 ? len + eps : -eps) };
    const cEnd: Point2D = { x: dStart.x + line.x * endT, y: dStart.y + line.y * endT };
    if (corridorHitsGrid(grid, cStart, cEnd, owner)) return null;
    return buildInlinePlacement(c, side, helpers);
  };

  const resolved = new Uint8Array(candidates.length);
  const bothInlineFree: number[] = [];

  // Pass 1a: Commit move=0 candidates that have exactly ONE statically free inline side (e.g., chain ends).
  for (let idx = 0; idx < candidates.length; idx++) {
    const c = candidates[idx];
    if (c.move !== 0) continue;
    const pos = inlineFits(c, 1);
    const neg = inlineFits(c, -1);
    if (pos && !neg) {
      commit(c, pos.layout, pos.textObb, pos.extraSegs);
      resolved[idx] = 1;
    } else if (!pos && neg) {
      commit(c, neg.layout, neg.textObb, neg.extraSegs);
      resolved[idx] = 1;
    } else if (pos && neg) {
      bothInlineFree.push(idx);
    }
  }

  // Pass 1b: Commit move=0 candidates that had both sides statically free (re-checking against Pass 1a/1b).
  for (let bi = 0; bi < bothInlineFree.length; bi++) {
    const idx = bothInlineFree[bi];
    const c = candidates[idx];
    const pos = inlineFits(c, 1);
    if (pos) {
      commit(c, pos.layout, pos.textObb, pos.extraSegs);
      resolved[idx] = 1;
      continue;
    }
    const neg = inlineFits(c, -1);
    if (neg) {
      commit(c, neg.layout, neg.textObb, neg.extraSegs);
      resolved[idx] = 1;
    }
  }

  // Pass 2: Remaining candidates (blocked on both inline sides, or DIMTMOVE 1 / 2) -> lift with short leader (or free for DIMTMOVE 2).
  for (let idx = 0; idx < candidates.length; idx++) {
    if (resolved[idx]) continue;
    const c = candidates[idx];
    const withLeaderLine = c.move !== 2;
    const pad = 0.1 * c.h;

    // For DIMTMOVE 1 and 2, first try their exact single-dim default placement so isolated dims stay identical.
    if (c.move === 1 || c.move === 2) {
      const baseObb = buildTextObb(c.base.textPoint, c.textAngle, c.h, c.visW, c.visH, c.label.length, c.owner, helpers);
      const baseExtra = c.base.extraLines ?? [];
      let ok = !textBoxHitsGrid(grid, baseObb, pad);
      if (ok && c.move === 1 && baseExtra.length >= 1) {
        const leader = baseExtra[baseExtra.length - 2];
        const landing = baseExtra[baseExtra.length - 1];
        if (leader && leaderHitsTextOrArrow(grid, leader[0], leader[1], c.owner, false)) ok = false;
        if (ok && landing && leaderHitsTextOrArrow(grid, landing[0], landing[1], c.owner, true)) ok = false;
      }
      if (ok) {
        commit(c, {
          textPoint: c.base.textPoint,
          ...(baseExtra.length ? { extraLines: baseExtra } : {}),
          ...(c.arrowsOut ? { arrowsOutside: true } : {}),
          ...(c.arrowsOut && c.ds.lineInside === false ? { dimLineHidden: true } : {}),
        }, baseObb, baseExtra);
        resolved[idx] = 1;
        continue;
      }
    }

    const baseLiftPos = Math.max(c.h * 1.9, c.extExt + c.h * 0.75);
    const baseLiftNeg = Math.max(c.h * 1.95, c.extExt + c.visH + c.h * 0.75);
    const tierStep = Math.max(c.h * 1.95, c.visH + c.h * 0.85);
    const lean = Math.min(0.45 * c.h, Math.max(0.15 * c.h, 0.35 * c.len));
    const uStep = Math.max(c.visW * 0.55 + c.h * 0.45, c.h * 1.8);

    type LiftedResult = ReturnType<typeof buildLiftedPlacement>;
    const pick: {
      clean: { score: number; placed: LiftedResult } | null;
      soft: { score: number; placed: LiftedResult } | null;
      fallback: LiftedResult | null;
    } = { clean: null, soft: null, fallback: null };

    const tryCandidate = (dirN: 1 | -1, lift: number, side: 1 | -1, uOff: number, dirPenalty: number, tier: number, isFirst: boolean): boolean => {
      const endPt: Point2D = {
        x: c.mid.x + c.n.x * (dirN * lift) + c.u.x * uOff,
        y: c.mid.y + c.n.y * (dirN * lift) + c.u.y * uOff,
      };
      const textPoint: Point2D = withLeaderLine
        ? { x: endPt.x + c.u.x * side * c.tw * 0.5, y: endPt.y + c.u.y * side * c.tw * 0.5 }
        : { x: endPt.x - c.n.x * c.h * DIM_TEXT_MIDDLE, y: endPt.y - c.n.y * c.h * DIM_TEXT_MIDDLE };
      const textObb = buildTextObb(textPoint, c.textAngle, c.h, c.visW, c.visH, c.label.length, c.owner, helpers);
      if (isFirst && !pick.fallback) pick.fallback = buildLiftedPlacement(c, endPt, side, withLeaderLine, helpers);

      if (textBoxHitsGrid(grid, textObb, pad)) return false;
      if (withLeaderLine) {
        const landingEnd: Point2D = { x: endPt.x + c.u.x * side * c.tw, y: endPt.y + c.u.y * side * c.tw };
        if (leaderHitsTextOrArrow(grid, endPt, landingEnd, c.owner, true)) return false;
        if (leaderHitsTextOrArrow(grid, c.mid, endPt, c.owner, false)) return false;
      }

      const leaderLen = dist(c.mid, endPt);
      const score = dirPenalty + tier * tierStep * 0.9 + leaderLen + (side === -1 ? 1e-4 : 0);
      const crossesStroke = withLeaderLine ? leaderCrossesNeighborStroke(grid, c.mid, endPt, c.owner) : false;

      if (!crossesStroke) {
        if (!pick.clean || score < pick.clean.score) {
          pick.clean = { score, placed: buildLiftedPlacement(c, endPt, side, withLeaderLine, helpers) };
        }
        return true;
      }
      if (!pick.soft || score < pick.soft.score) {
        pick.soft = { score, placed: buildLiftedPlacement(c, endPt, side, withLeaderLine, helpers) };
      }
      return false;
    };

    const prefLift = c.prefN === 1 ? baseLiftPos : baseLiftNeg;
    const altN = (c.prefN === 1 ? -1 : 1) as 1 | -1;
    const altLift = altN === 1 ? baseLiftPos : baseLiftNeg;

    for (let tier = 0; tier <= 8; tier++) {
      const lift = prefLift + tier * tierStep;
      // 1) Try the two tightest symmetric leans on the preferred side (away from the measured part) first.
      const cleanPos = tryCandidate(c.prefN, lift, 1, lean, 0, tier, tier === 0);
      const cleanNeg = tryCandidate(c.prefN, lift, -1, -lean, 0, tier, false);
      if (cleanPos || cleanNeg) break;

      // 2) Try straight up/down with horizontal landing
      const cleanZPos = tryCandidate(c.prefN, lift, 1, 0, 0, tier, false);
      const cleanZNeg = tryCandidate(c.prefN, lift, -1, 0, 0, tier, false);
      if (cleanZPos || cleanZNeg) break;

      // 3) Fan out progressively along u on this tier
      for (let k = 1; k <= 4; k++) {
        const off = lean + k * uStep;
        const c1 = tryCandidate(c.prefN, lift, 1, off, 0, tier, false);
        const c2 = tryCandidate(c.prefN, lift, -1, -off, 0, tier, false);
        if (c1 || c2) break;
      }
      if (pick.clean) break;
    }

    // Only consider the opposite normal side (towards p1..p2) if no collision-free spot exists on the outer side.
    if (!pick.clean) {
      const dirPenalty = 3 * tierStep;
      for (let tier = 0; tier <= 4; tier++) {
        const aLift = altLift + tier * tierStep;
        if (tryCandidate(altN, aLift, 1, lean, dirPenalty, tier, false) || tryCandidate(altN, aLift, -1, -lean, dirPenalty, tier, false)) break;
        if (tryCandidate(altN, aLift, 1, 0, dirPenalty, tier, false) || tryCandidate(altN, aLift, -1, 0, dirPenalty, tier, false)) break;
      }
    }

    const chosen = pick.clean?.placed ?? pick.soft?.placed ?? pick.fallback!;
    commit(c, chosen.layout, chosen.textObb, chosen.extraSegs);
    resolved[idx] = 1;
  }

  return overrides;
}

function getSpaceCache(entities: readonly CadEntity[], doc: CadDocument, helpers: NeighborResolverHelpers): CacheEntry {
  const existing = spaceCache.get(entities);
  const ds = doc.dimStyle;
  if (
    existing &&
    existing.len === entities.length &&
    existing.dimStyle === ds &&
    existing.dimStyles === doc.dimStyles &&
    existing.layers === doc.layers &&
    existing.th === ds.textHeight &&
    existing.asz === ds.arrowSize &&
    existing.sc === ds.scale &&
    existing.extExt === ds.extExtend &&
    existing.textMove === (ds.textMove ?? 0) &&
    existing.fit === (ds.fit ?? 3) &&
    existing.textInside === Boolean(ds.textInside) &&
    existing.lineInside === (ds.lineInside !== false)
  ) {
    return existing;
  }
  const styleSig = styleSignature(ds, doc.dimStyles);
  const layerVisSig = layerVisSignature(doc.layers);
  if (
    existing &&
    existing.len === entities.length &&
    existing.styleSig === styleSig &&
    existing.layerVisSig === layerVisSig
  ) {
    existing.dimStyle = ds;
    existing.th = ds.textHeight;
    existing.asz = ds.arrowSize;
    existing.sc = ds.scale;
    existing.extExt = ds.extExtend;
    existing.textMove = ds.textMove ?? 0;
    existing.fit = ds.fit ?? 3;
    existing.textInside = Boolean(ds.textInside);
    existing.lineInside = ds.lineInside !== false;
    existing.dimStyles = doc.dimStyles;
    existing.layers = doc.layers;
    return existing;
  }
  const entitySet = new Set<CadEntity>(entities);
  const overrides = solveSpace(entities, doc, helpers);
  const entry: CacheEntry = {
    len: entities.length,
    dimStyle: ds,
    th: ds.textHeight,
    asz: ds.arrowSize,
    sc: ds.scale,
    extExt: ds.extExtend,
    textMove: ds.textMove ?? 0,
    fit: ds.fit ?? 3,
    textInside: Boolean(ds.textInside),
    lineInside: ds.lineInside !== false,
    styleSig,
    dimStyles: doc.dimStyles,
    layers: doc.layers,
    layerVisSig,
    entitySet,
    overrides,
  };
  spaceCache.set(entities, entry);
  return entry;
}

/**
 * Resolve neighbor-aware layout for a narrow auto-outside straight dimension.
 * Returns `undefined` when the dimension keeps its default single-dimension layout.
 */
export function resolveStraightDimensionNeighborLayout(
  dim: DimensionEntity,
  doc: CadDocument,
  helpers: NeighborResolverHelpers,
): StraightNeighborLayout | undefined {
  if (dim.userTextPos) return undefined;
  const entities = doc.entities;
  if (entities.length >= 2) {
    let entry = getSpaceCache(entities, doc, helpers);
    const hit = entry.overrides.get(dim);
    if (hit) return hit;
    if (!entry.entitySet.has(dim)) {
      // Handle in-place replacement in tests (`doc.entities[i] = ...`) without changing array length.
      if (entities.includes(dim)) {
        spaceCache.delete(entities);
        entry = getSpaceCache(entities, doc, helpers);
        return entry.overrides.get(dim);
      }
      // Check paper-space entities if this dimension lives on a sheet layout.
      for (let i = 0; i < doc.layouts.length; i++) {
        const pe = doc.layouts[i].paperEntities;
        if (pe && pe.length >= 2 && pe.includes(dim)) {
          return getSpaceCache(pe, doc, helpers).overrides.get(dim);
        }
      }
      return undefined;
    }
    return undefined;
  }
  // Check paper-space entities if model space has < 2 entities.
  for (let i = 0; i < doc.layouts.length; i++) {
    const pe = doc.layouts[i].paperEntities;
    if (pe && pe.length >= 2 && pe.includes(dim)) {
      return getSpaceCache(pe, doc, helpers).overrides.get(dim);
    }
  }
  return undefined;
}

/**
 * O(1) cache probe used before computing base straight layout on hot render/pan loops.
 * Returns:
 * - `StraightNeighborLayout` when an override is cached (caller skips base straight layout),
 * - `null` when the cache is valid and confirmed no override applies to `dim`,
 * - `undefined` on cache miss (caller should compute base layout and resolve if needed).
 */
export function peekCachedStraightDimensionNeighborLayout(
  dim: DimensionEntity,
  doc: CadDocument,
): StraightNeighborLayout | null | undefined {
  if (dim.userTextPos) return null;
  const entities = doc.entities;
  if (entities.length < 2) {
    for (let i = 0; i < doc.layouts.length; i++) {
      const pe = doc.layouts[i].paperEntities;
      if (pe && pe.length >= 2) return undefined;
    }
    return null;
  }
  const existing = spaceCache.get(entities);
  if (!existing) return undefined;
  const ds = doc.dimStyle;
  if (
    existing.len !== entities.length ||
    existing.dimStyle !== ds ||
    existing.dimStyles !== doc.dimStyles ||
    existing.layers !== doc.layers ||
    existing.th !== ds.textHeight ||
    existing.asz !== ds.arrowSize ||
    existing.sc !== ds.scale ||
    existing.extExt !== ds.extExtend ||
    existing.textMove !== (ds.textMove ?? 0) ||
    existing.fit !== (ds.fit ?? 3) ||
    existing.textInside !== Boolean(ds.textInside) ||
    existing.lineInside !== (ds.lineInside !== false)
  ) {
    return undefined;
  }
  const hit = existing.overrides.get(dim);
  if (hit) return hit;
  if (existing.entitySet.has(dim)) return null;
  return undefined;
}
