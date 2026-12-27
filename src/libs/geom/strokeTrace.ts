import type { Point2D } from './types';

interface Component {
  first: number;
  last: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

// Work on whole components before thinning. A run of glyphs can contain
// closed counters (0, O), but a row of identical drilled holes must survive.
function filterMarks(a: Uint8Array, stride: number, offsets: number[]) {
  const queue = new Int32Array(a.length);
  const candidates: Component[] = [];
  let tail = 0, removed = 0;
  const limit = Math.max(12, Math.max(stride, a.length / stride) * 0.065);
  for (let i = stride; i < a.length - stride; i++) {
    if (a[i] !== 1) continue;
    const first = tail;
    a[i] = 2;
    queue[tail++] = i;
    let x = stride, y = a.length, right = 0, bottom = 0;
    for (let k = first; k < tail; k++) {
      const p = queue[k], u = p % stride, v = Math.floor(p / stride);
      x = Math.min(x, u); y = Math.min(y, v);
      right = Math.max(right, u); bottom = Math.max(bottom, v);
      for (const step of offsets) {
        const q = p + step;
        if (a[q] === 1) { a[q] = 2; queue[tail++] = q; }
      }
    }
    const w = right - x + 1, h = bottom - y + 1;
    if (Math.max(w, h) <= 2) {
      for (let k = first; k < tail; k++) a[queue[k]] = 0;
      removed++;
    } else if (h <= limit && w <= limit * 1.6) {
      candidates.push({ first, last: tail, x, y, w, h });
    }
  }
  candidates.sort((a, b) => a.x - b.x);
  const rows: Component[][] = [];
  for (const c of candidates) {
    let row: Component[] | undefined;
    for (let j = rows.length - 1; j >= 0; j--) {
      const r = rows[j], prev = r[r.length - 1];
      if (c.x - prev.x > limit * 3) { rows.splice(j, 1); continue; }
      const h = Math.max(prev.h, c.h);
      if (c.x >= prev.x + prev.w - 1 && c.x - prev.x - prev.w <= h * 1.2
        && Math.abs(c.y + c.h - prev.y - prev.h) <= 0.36 * h) {
        row = r; break;
      }
    }
    if (!row) { row = []; rows.push(row); }
    row.push(c);
    // Mark the whole row once we have evidence, then just its new members.
    if (row.length >= 3 && (a[queue[row[0].first]] === 0
      || row.some(g => g.w < g.h * 0.83))) {
      const from = a[queue[row[0].first]] === 0 ? row.length - 1 : 0;
      for (let j = from; j < row.length; j++) {
        const g = row[j];
        for (let k = g.first; k < g.last; k++) a[queue[k]] = 0;
        removed++;
      }
    }
  }
  for (let i = 0; i < tail; i++) if (a[queue[i]]) a[queue[i]] = 1;
  return removed;
}

// Zhang-Suen parallel thinning. A zero border lets strokes meet any image edge.
// Only the frontier of a deletion can change eligibility in later passes.
function thin(a: Uint8Array, offsets: number[]) {
  const active = new Int32Array(a.length), next = new Uint8Array(a.length);
  const remove = new Int32Array(a.length);
  let count = 0;
  for (let p = 0; p < a.length; p++) {
    if (a[p] && offsets.some(d => !a[p + d])) { active[count++] = p; next[p] = 1; }
  }
  while (count) {
    let changed = 0;
    for (let phase = 0; phase < 2; phase++) {
      let n = 0;
      for (let k = 0; k < count; k++) {
        const p = active[k];
        if (!a[p]) continue;
        let degree = 0, runs = 0, prev = a[p + offsets[7]];
        for (const d of offsets) {
          const bit = a[p + d];
          degree += bit;
          runs += bit && !prev ? 1 : 0;
          prev = bit;
        }
        if (degree < 2 || degree > 6 || runs !== 1) continue;
        const N = a[p + offsets[0]], E = a[p + 1], S = a[p + offsets[4]], W = a[p - 1];
        if (phase ? N && W && (E || S) : E && S && (N || W)) continue;
        remove[n++] = p;
      }
      changed += n;
      for (let i = 0; i < n; i++) {
        const p = remove[i];
        a[p] = 0;
        for (const d of offsets) {
          const q = p + d;
          if (a[q] && !next[q]) { active[count++] = q; next[q] = 1; }
        }
      }
    }
    if (!changed) break;
    let live = 0;
    for (let i = 0; i < count; i++) if (a[active[i]]) active[live++] = active[i];
    count = live;
  }
}

export function traceStrokes(width: number, height: number, mask: Uint8Array, filter: boolean) {
  const s = width + 2, a = new Uint8Array(s * (height + 2));
  for (let y = 0; y < height; y++) a.set(mask.subarray(y * width, (y + 1) * width), (y + 1) * s + 1);
  const offsets = [-s, 1 - s, 1, s + 1, s, s - 1, -1, -s - 1];
  const removed = filter ? filterMarks(a, s, offsets) : 0;
  thin(a, offsets);
  const edges = new Uint8Array(a.length), degree = new Uint8Array(a.length);
  for (let p = 0; p < a.length; p++) {
    if (!a[p]) continue;
    for (let d = 0; d < 8; d++) {
      // Do not shortcut a right angle via the diagonal.
      if ((d & 1) && (a[p + offsets[d - 1]] || a[p + offsets[(d + 1) % 8]])) continue;
      if (a[p + offsets[d]]) { edges[p] |= 1 << d; degree[p]++; }
    }
  }
  const paths: { points: Point2D[]; closed: boolean }[] = [];
  const point = (p: number) => ({ x: p % s - 0.5, y: height + 0.5 - Math.floor(p / s) });
  // Open branches first, then cycles. Consume each undirected edge once.
  for (let pass = 0; pass <= 1; pass++) {
    for (let i = 0; i < a.length; i++) {
      if (!edges[i] || (!pass && degree[i] === 2)) continue;
      while (edges[i]) {
        const points = [point(i)];
        let p = i;
        do {
          const d = 31 - Math.clz32(edges[p]);
          edges[p] &= ~(1 << d);
          p += offsets[d];
          edges[p] &= ~(1 << ((d + 4) % 8));
          if (p !== i) points.push(point(p));
        } while (p !== i && degree[p] === 2 && edges[p]);
        if (points.length > 1) paths.push({ points, closed: p === i });
      }
    }
  }
  return { paths, removed };
}
