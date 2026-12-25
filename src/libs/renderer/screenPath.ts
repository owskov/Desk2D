/**
 * Canvas paths keep 32-bit coordinates. At a high zoom a long line or a large arc reaches millions or billions of
 * pixels off screen, where 32-bit steps are many pixels wide: the visible part moved or vanished
 * (zoom-meget-smaa-dele-01). ScreenPath clips strokes in 64-bit numbers to ±SCREEN_GUARD_PX first, where a 32-bit
 * step is 1/64 px. A path that stays inside the guard is passed through call for call, so normal views and exports
 * draw exactly as before.
 */
export const SCREEN_GUARD_PX = 2 ** 18;
const G = SCREEN_GUARD_PX;
/** Largest gap between an arc and its chords when the arc is sampled (as CURVE_TOLERANCE_PX in the renderer). */
const ARC_TOLERANCE_PX = 0.25;
const MAX_ARC_SEGMENTS = 4096;
const TAU = Math.PI * 2;

export interface PathSink {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number, counterclockwise?: boolean): void;
  closePath(): void;
}

const inside = (x: number, y: number) => x >= -G && x <= G && y >= -G && y <= G;

/** Liang–Barsky clip of a segment to the guard square; writes into `out` and returns false when it misses. */
function clipSegment(x1: number, y1: number, x2: number, y2: number, out: number[]): boolean {
  const dx = x2 - x1, dy = y2 - y1;
  let t0 = 0, t1 = 1;
  const p = [-dx, dx, -dy, dy];
  const q = [x1 + G, G - x1, y1 + G, G - y1];
  for (let i = 0; i < 4; i++) {
    if (p[i] === 0) {
      if (q[i] < 0) return false;
      continue;
    }
    const t = q[i] / p[i];
    if (p[i] < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
    else { if (t < t0) return false; if (t < t1) t1 = t; }
  }
  out[0] = x1 + t0 * dx; out[1] = y1 + t0 * dy; out[2] = x1 + t1 * dx; out[3] = y1 + t1 * dy;
  return true;
}

/** Canvas arc(sa, ea, ccw) as a start angle and a signed sweep. */
function arcSweep(sa: number, ea: number, ccw: boolean): number {
  if (!ccw) {
    if (ea - sa >= TAU) return TAU;
    let d = (ea - sa) % TAU;
    if (d < 0) d += TAU;
    return d;
  }
  if (sa - ea >= TAU) return -TAU;
  let d = (sa - ea) % TAU;
  if (d < 0) d += TAU;
  return -d;
}

/**
 * The angles (around the centre) at which a circle of radius r can show inside the guard, as one interval
 * [from, to] with to − from ≤ 2π, or null when the circle misses the guard.
 */
function visibleAngles(cx: number, cy: number, r: number): [number, number] | null {
  const nx = Math.max(-G, Math.min(G, cx)), ny = Math.max(-G, Math.min(G, cy));
  if (Math.hypot(cx - nx, cy - ny) > r) return null; // the whole guard is farther away than the circle
  let far = 0;
  for (const [x, y] of [[-G, -G], [G, -G], [G, G], [-G, G]]) far = Math.max(far, Math.hypot(x - cx, y - cy));
  if (far < r) return null; // the guard lies inside the circle
  if (inside(cx, cy)) return [0, TAU];
  const ref = Math.atan2(-cy, -cx);
  let lo = Infinity, hi = -Infinity;
  for (const [x, y] of [[-G, -G], [G, -G], [G, G], [-G, G]]) {
    let a = Math.atan2(y - cy, x - cx) - ref;
    a -= TAU * Math.round(a / TAU);
    lo = Math.min(lo, a); hi = Math.max(hi, a);
  }
  return [ref + lo, ref + hi];
}

export class ScreenPath implements PathSink {
  private penX = NaN;
  private penY = NaN;
  private startX = NaN;
  private startY = NaN;
  /** Last point actually given to the sink; NaN after a clipped gap. */
  private atX = NaN;
  private atY = NaN;
  /** True once anything was clipped: a native closePath would then jump, so the closing edge is drawn instead. */
  private clipped = false;
  private readonly seg: number[] = [0, 0, 0, 0];

  constructor(private readonly sink: PathSink) {}

  moveTo(x: number, y: number): void {
    this.penX = this.startX = x;
    this.penY = this.startY = y;
    if (inside(x, y)) {
      this.sink.moveTo(x, y);
      this.atX = x; this.atY = y;
    } else {
      this.clipped = true;
      this.atX = this.atY = NaN;
    }
  }

  lineTo(x: number, y: number): void {
    if (Number.isNaN(this.penX)) { this.moveTo(x, y); return; }
    this.segment(this.penX, this.penY, x, y);
    this.penX = x; this.penY = y;
  }

  closePath(): void {
    if (Number.isNaN(this.startX)) return;
    if (!this.clipped && this.atX === this.penX && this.atY === this.penY) {
      this.sink.closePath();
      this.atX = this.startX; this.atY = this.startY;
    } else if (this.penX !== this.startX || this.penY !== this.startY) {
      this.segment(this.penX, this.penY, this.startX, this.startY);
    }
    this.penX = this.startX; this.penY = this.startY;
  }

  arc(cx: number, cy: number, r: number, sa: number, ea: number, ccw = false): void {
    if (!(r >= 0) || !Number.isFinite(cx) || !Number.isFinite(cy)) return;
    const sweep = arcSweep(sa, ea, ccw);
    const endX = cx + r * Math.cos(sa + sweep), endY = cy + r * Math.sin(sa + sweep);
    if (Math.abs(cx) <= G && Math.abs(cy) <= G && r <= G) {
      const sx = cx + r * Math.cos(sa), sy = cy + r * Math.sin(sa);
      const fresh = Number.isNaN(this.penX);
      const continuous = fresh || (!Number.isNaN(this.atX) && this.atX === this.penX && this.atY === this.penY);
      if (!continuous) {
        // The canvas joins the current point to the arc start; draw that joint clipped, then the arc from its start.
        if (!Number.isNaN(this.penX)) this.segment(this.penX, this.penY, sx, sy);
        if (this.atX !== sx || this.atY !== sy) this.sink.moveTo(sx, sy);
      }
      if (Number.isNaN(this.startX)) { this.startX = sx; this.startY = sy; }
      this.sink.arc(cx, cy, r, sa, ea, ccw);
      this.penX = this.atX = endX; this.penY = this.atY = endY;
      return;
    }
    this.clipped = true;
    const sx = cx + r * Math.cos(sa), sy = cy + r * Math.sin(sa);
    if (Number.isNaN(this.startX)) { this.startX = sx; this.startY = sy; }
    if (!Number.isNaN(this.penX)) this.segment(this.penX, this.penY, sx, sy);
    this.penX = sx; this.penY = sy;
    const win = visibleAngles(cx, cy, r);
    if (win && sweep !== 0) {
      // The arc as an increasing angle range [a0, a1]; draw its overlap with the visible window (in any turn).
      const a0 = sweep > 0 ? sa : sa + sweep, a1 = sweep > 0 ? sa + sweep : sa;
      const step = 2 * Math.acos(Math.max(-1, 1 - ARC_TOLERANCE_PX / Math.max(r, ARC_TOLERANCE_PX)));
      const parts: [number, number][] = [];
      for (let k = Math.floor((a0 - win[1]) / TAU); k <= Math.ceil((a1 - win[0]) / TAU); k++) {
        const lo = Math.max(a0, win[0] + k * TAU), hi = Math.min(a1, win[1] + k * TAU);
        if (hi > lo) parts.push([lo, hi]);
      }
      if (sweep < 0) parts.reverse();
      for (const [lo, hi] of parts) {
        const n = Math.min(MAX_ARC_SEGMENTS, Math.max(1, Math.ceil((hi - lo) / step)));
        const from = sweep > 0 ? lo : hi, span = sweep > 0 ? hi - lo : lo - hi;
        let px = cx + r * Math.cos(from), py = cy + r * Math.sin(from);
        this.atX = this.atY = NaN;
        for (let i = 1; i <= n; i++) {
          const a = from + (span * i) / n;
          const x = cx + r * Math.cos(a), y = cy + r * Math.sin(a);
          this.segment(px, py, x, y);
          px = x; py = y;
        }
      }
    }
    this.penX = endX; this.penY = endY;
    this.atX = this.atY = NaN;
  }

  private segment(x1: number, y1: number, x2: number, y2: number): void {
    if (inside(x1, y1) && inside(x2, y2)) {
      if (this.atX !== x1 || this.atY !== y1) this.sink.moveTo(x1, y1);
      this.sink.lineTo(x2, y2);
      this.atX = x2; this.atY = y2;
      return;
    }
    this.clipped = true;
    const s = this.seg;
    if (!clipSegment(x1, y1, x2, y2, s)) { this.atX = this.atY = NaN; return; }
    if (this.atX !== s[0] || this.atY !== s[1]) this.sink.moveTo(s[0], s[1]);
    this.sink.lineTo(s[2], s[3]);
    this.atX = s[2]; this.atY = s[3];
  }
}
