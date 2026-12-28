import { HATCH_DEFINITIONS, HATCH_PATTERNS, isMaterial, materialDefinition, type Point2D } from '@geom/index';
import type { CadDocument, CadEntity, CustomPatDefinition, HatchEntity, MLineEntity } from './types';

/** Raster coordinates run down from the top of a single square pixel. Close the clip exactly once. */
export function wipeoutRecord(points: Point2D[]) {
  let x = Infinity, y = Infinity, right = -Infinity, top = -Infinity;
  for (const p of points) {
    x = Math.min(x, p.x);
    y = Math.min(y, p.y);
    right = Math.max(right, p.x);
    top = Math.max(top, p.y);
  }
  const size = Math.max(right - x, top - y);
  if (points.length < 3 || !(size > 0) || !Number.isFinite(size)) return null;
  const clip = points.map(p => ({ x: (p.x - x) / size - 0.5, y: 0.5 - (p.y - y) / size }));
  const last = clip[clip.length - 1];
  if (last.x !== clip[0].x || last.y !== clip[0].y) clip.push(clip[0]);
  return { x, y, size, clip };
}

/** The first parameter of each element is measured along the miter, not normal to the segment. */
export function mlineRecord(wall: MLineEntity) {
  const { points, closed, caps, width, justification } = wall;
  const n = points.length;
  if (n < (closed ? 3 : 2) || n > 32767 || !(width > 0) || wall.joints?.length || wall.openings?.length) return null;
  const just = justification === 'top' ? 0 : justification === 'bottom' ? 2 : 1;
  const dirs: Point2D[] = [];
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const next = points[(i + 1) % n];
    const x = next.x - points[i].x, y = next.y - points[i].y;
    const length = Math.hypot(x, y);
    if (!(length > 0)) return null;
    dirs.push({ x: x / length, y: y / length });
  }
  if (!closed) dirs.push(dirs[n - 2]);
  const vertices = [];
  for (let i = 0; i < n; i++) {
    const dir = dirs[i], prev = i || closed ? dirs[(i + n - 1) % n] : dir;
    const x = -prev.y - dir.y, y = prev.x + dir.x;
    const length = Math.hypot(x, y);
    // Match computeMLineOutlines' miter limit. Overlong spikes must not appear only in the file.
    if (length < 1e-8) return null;
    const largest = just === 1 ? width / 2 : width;
    if (2 * largest / length >= largest * 6 + 1) return null;
    const miter = { x: x / length, y: y / length };
    const step = width / length;
    vertices.push({ point: points[i], dir, miter, offsets: [just * step, (just - 2) * step] });
  }
  return { width, just, flags: 1 | (closed ? 2 : 0) | (caps ? 0 : 12), vertices };
}

/** Explicit DXF/DWG pattern families include the stored entity rotation and scale already. */
export function patternRecord(e: HatchEntity, custom?: CustomPatDefinition) {
  const angle = Number.isFinite(e.angle) ? e.angle : 0;
  const scale = Number.isFinite(e.scale) && e.scale > 0 ? e.scale : 1;
  if (custom) {
    const lines = custom.lines.map(f => {
      const degrees = ((f.angleDeg + angle) % 360 + 360) % 360;
      const radians = degrees * Math.PI / 180;
      const c = Math.cos(radians) * scale, s = Math.sin(radians) * scale;
      return {
        degrees, radians, x: f.originX * scale, y: f.originY * scale,
        dx: f.deltaX * c - f.deltaY * s, dy: f.deltaX * s + f.deltaY * c,
        dash: f.dashes.map(d => d * scale),
      };
    });
    return { angle, scale, lines };
  }
  if (isMaterial(e.pattern)) return { angle, scale, lines: materialDefinition(e.pattern, e.loops, angle, scale) };
  const families = e.pattern !== 'SOLID' && Object.prototype.hasOwnProperty.call(HATCH_DEFINITIONS, e.pattern)
    ? HATCH_DEFINITIONS[e.pattern] : HATCH_DEFINITIONS.ANSI31;
  const lines = families.map(f => {
    const degrees = ((f.angleDeg + angle) % 360 + 360) % 360;
    const radians = degrees * Math.PI / 180;
    const c = Math.cos(radians) * scale, s = Math.sin(radians) * scale;
    const x = f.offsetX ?? 0, y = f.offsetY ?? 0;
    return {
      degrees, radians, x: x * c - y * s, y: x * s + y * c,
      dx: -f.spacing * s, dy: f.spacing * c,
      dash: (f.dash ?? []).map((d, i) => (i % 2 ? -d : d) * scale),
    };
  });
  return { angle, scale, lines };
}

/** Resolve references only within the owning space, and only for unambiguous single objects. */
export function restoreHatchLinks(doc: CadDocument, links: ReadonlyMap<string, string[][]>, handleOf: (e: CadEntity) => string | undefined) {
  if (!links.size) return;
  for (const space of drawingSpaces(doc)) {
    const ids = new Map<string, string>();
    for (const e of space) {
      const handle = handleOf(e);
      if (handle) ids.set(handle, ids.has(handle) ? '' : e.id);
    }
    for (const e of space) {
      if (e.type !== 'hatch') continue;
      const groups = links.get(handleOf(e) ?? '');
      if (!groups || groups.length !== e.loops.length) continue;
      const sources = groups.map(group => group.map(h => ids.get(h) ?? ''));
      if (sources.some(group => !group.length || group.some(id => !id || id === e.id))) continue;
      e.associativeIds = sources.map(group => group.length === 1 ? group[0] : null);
      if (sources.some(group => group.length > 1)) e.associativeLoopGroups = sources.map(group => group.length > 1 ? group : null);
    }
  }
}

export function hatchSources(e: HatchEntity) {
  if (e.associativeBoundary) return;
  const groups = e.loops.map((_, j) => {
    const group = e.associativeLoopGroups?.[j], single = e.associativeIds?.[j];
    return group?.length ? group : single ? [single] : [];
  });
  return groups.length && groups.every(group => group.length) ? groups : undefined;
}

export function hideMaskFrames(doc: CadDocument) {
  doc.settings.wipeoutFrame = false;
  for (const space of drawingSpaces(doc)) {
    for (const e of space) if (e.type === 'wipeout') e.showFrame = false;
  }
}

export function customPattern(doc: CadDocument, e: HatchEntity) {
  const name = e.customPatternName?.toUpperCase();
  if (!name || !/^[A-Z0-9_$-]{1,31}$/.test(name) || (HATCH_PATTERNS as string[]).includes(name)) return;
  return doc.customHatchPatterns?.find(p => p.lines.length && p.name.toUpperCase() === name);
}

/** Convert the rotated drawing-space offsets back to the PAT file's local axes. */
export function readCustomPattern(patterns: CustomPatDefinition[], name: string, angle: number, scale: number,
  lines: { radians: number; x: number; y: number; dx: number; dy: number; dash: number[] }[]) {
  if (!/^[A-Z0-9_$-]{1,31}$/.test(name) || !lines.length || lines.length > 256 || !(scale > 0)) return;
  const defs: CustomPatDefinition['lines'] = [];
  for (const line of lines) {
    const c = Math.cos(line.radians) / scale, s = Math.sin(line.radians) / scale;
    const angleDeg = line.radians * 180 / Math.PI - angle;
    const originX = line.x / scale, originY = line.y / scale;
    const deltaX = line.dx * c + line.dy * s, deltaY = line.dy * c - line.dx * s;
    if (line.dash.length > 64 || Math.abs(deltaY) < 1e-6) return;
    const dashes = line.dash.map(d => d / scale);
    if (![angleDeg, originX, originY, deltaX, deltaY, ...dashes].every(n => Number.isFinite(n) && Math.abs(n) <= 1e7)) return;
    defs.push({ angleDeg, originX, originY, deltaX, deltaY, dashes });
  }
  const old = patterns.find(p => p.name === name);
  if (!old) {
    if (patterns.length >= 256) return;
    patterns.push({ name, lines: defs });
  } else {
    const near = (a: number, b: number) => Math.abs(a - b) < 1e-7;
    if (old.lines.length !== defs.length || !old.lines.every((a, i) => {
      const b = defs[i];
      return near(Math.sin((a.angleDeg - b.angleDeg) * Math.PI / 360), 0)
        && near(a.originX, b.originX) && near(a.originY, b.originY) && near(a.deltaX, b.deltaX) && near(a.deltaY, b.deltaY)
        && a.dashes.length === b.dashes.length && a.dashes.every((d, j) => near(d, b.dashes[j]));
    })) return;
  }
  return name;
}

export const exchangeIssues = ['cadExchange.wall', 'cadExchange.frame', 'cadExchange.boundary', 'cadExchange.pattern'] as const;

/** Bound references can introduce classes and styles even when model space contains only an XREF. */
export function withLoadedReferences(spaces: CadEntity[][]) {
  const all = new Set(spaces);
  for (const space of all) {
    for (const e of space) if (e.type === 'xref' && e.loaded && e.entities) all.add(e.entities);
  }
  return [...all];
}

function drawingSpaces(doc: CadDocument) {
  return withLoadedReferences([
    doc.entities,
    ...Object.values(doc.blocks).map(b => b.entities),
    ...(doc.layouts ?? []).map(l => l.paperEntities ?? []),
  ]);
}

/** Only report limitations present in this drawing, in both single-file and batch saves. */
export function exchangeLosses(doc: CadDocument) {
  let visible = false, hidden = false, fixed = false, detached = false, replaced = false;
  for (const space of drawingSpaces(doc)) {
    let boundaries: Set<string> | undefined;
    for (const e of space) {
      if (e.type === 'wipeout') {
        if (e.showFrame || doc.settings.wipeoutFrame) visible = true;
        else hidden = true;
      }
      if (e.type === 'mline' && (e.joints?.length || e.openings?.length)) fixed = true;
      if (e.type !== 'hatch' || e.pattern === 'SOLID') continue;
      if (e.customPatternName && !customPattern(doc, e)) replaced = true;
      if (detached || !(e.associativeIds?.some(Boolean) || e.associativeLoopGroups?.some(g => g?.length))) continue;
      boundaries ??= new Set(space.filter(isHatchSource).map(entity => entity.id));
      const groups = hatchSources(e);
      if (!groups || groups.some(g => g.some(id => !boundaries!.has(id)))) detached = true;
    }
  }
  return exchangeIssues.filter(key => {
    switch (key) {
      case 'cadExchange.wall': return fixed;
      case 'cadExchange.frame': return visible && hidden;
      case 'cadExchange.boundary': return detached;
      case 'cadExchange.pattern': return replaced;
    }
  });
}

export function isHatchSource(e: CadEntity) {
  return e.type === 'polyline' || e.type === 'line' || e.type === 'arc' || e.type === 'circle' || e.type === 'ellipse';
}
