import type { Point2D } from '@geom/index';
import type { CadDocument, CadEntity, LineEntity, WireRailRef, TextEntity, HatchEntity } from './types';
import { mmPerUnit } from './v4SymbolLibrary';

export type Rail = LineEntity & { rail: NonNullable<LineEntity['rail']> };

export function isRail(e: CadEntity): e is Rail {
  return e.type === 'line' && !!e.rail;
}

export function railAxis(line: LineEntity) {
  const x = Math.abs(line.p2.x - line.p1.x), y = Math.abs(line.p2.y - line.p1.y);
  if (line.wallJamb || line.centerMarkOf || !Number.isFinite(x + y)) return null;
  if (x > 1e-9 && y <= 1e-9) return 'horizontal';
  if (y > 1e-9 && x <= 1e-9) return 'vertical';
  return null;
}

export function validRailName(s: unknown): s is string {
  return typeof s === 'string' && !!s.trim() && s === s.trim() && s.length <= 80 && !/[\x00-\x1f\x7f]/.test(s);
}

export function validRailRef(r: Record<string, unknown>): r is Record<string, unknown> & WireRailRef {
  return r.kind === 'rail' && validRailName(r.railKey) && typeof r.t === 'number' && r.t >= 0 && r.t <= 1
    && r.insertId === undefined && r.pinId === undefined;
}

export function railPoint(line: LineEntity, t: number): Point2D {
  return { x: line.p1.x + t * (line.p2.x - line.p1.x), y: line.p1.y + t * (line.p2.y - line.p1.y) };
}

export function projectRail(line: Rail, p: Point2D) {
  const axis = railAxis(line);
  if (!axis) return null;
  const k = axis === 'horizontal' ? 'x' : 'y';
  const t = Math.max(0, Math.min(1, (p[k] - line.p1[k]) / (line.p2[k] - line.p1[k])));
  const ref: WireRailRef = { kind: 'rail', railKey: line.rail.key, t };
  return { ref, point: railPoint(line, t) };
}

/** A repeated key never resolves, even if the two lines overlap. */
export function railIndex(doc: Pick<CadDocument, 'entities'>) {
  const rails = new Map<string, Rail>();
  const names = new Set<string>(), invalid = new Set<string>();
  for (const e of doc.entities) {
    if (!isRail(e)) continue;
    const { key, name } = e.rail;
    if (!validRailName(key) || !validRailName(name) || !railAxis(e) || rails.has(key) || names.has(name.toUpperCase())) {
      invalid.add(key);
    }
    rails.set(key, e);
    if (typeof name === 'string') names.add(name.toUpperCase());
  }
  for (const key of invalid) rails.delete(key);
  return { rails, invalid };
}

export type RailMark = (TextEntity | HatchEntity) & { railMark: string };
const cache = new WeakMap<CadEntity[], { nets: CadDocument['wireNets']; units: string; marks: RailMark[] }>();

/** Derived once per drawing revision. Never selectable, stored in F2D or counted as independent geometry. */
export function railMarks(doc: CadDocument): readonly RailMark[] {
  const units = doc.settings.units;
  const found = cache.get(doc.entities);
  if (found && found.nets === doc.wireNets && found.units === units) return found.marks;
  const marks: RailMark[] = [];
  const h = 3.5 / mmPerUnit(units);
  const seen = new Set<string>();
  const { rails } = railIndex(doc);
  for (const line of rails.values()) {
    const { key, name } = line.rail;
    const railMark = JSON.stringify([key, 'name']);
    const position = { x: line.p1.x + h * 0.55, y: line.p1.y + h * 0.65 };
    marks.push({ ...style(line), id: 'rail:' + railMark, railMark, type: 'text', position,
      text: name, height: h, rotation: 0, align: 'left' });
  }
  for (const { from } of doc.wireNets ?? []) {
    if (from.kind !== 'rail') continue;
    const line = rails.get(from.railKey);
    if (!line) continue;
    const railMark = JSON.stringify([from.railKey, from.t]);
    if (seen.has(railMark)) continue;
    seen.add(railMark);
    const p = railPoint(line, from.t);
    const loop = Array.from({ length: 32 }, (_, i) => {
      const a = i * Math.PI / 16;
      return { x: p.x + h * 0.32 * Math.cos(a), y: p.y + h * 0.32 * Math.sin(a) };
    });
    marks.push({ ...style(line), id: 'rail:' + railMark, railMark, type: 'hatch', loops: [loop],
      pattern: 'SOLID', scale: 1, angle: 0, solidOpacity: 1 });
  }
  cache.set(doc.entities, { nets: doc.wireNets, units, marks });
  return marks;
}

function style({ layer, color, visible, linetype, lineweight, ltscale }: LineEntity) {
  return { layer, color, visible, linetype, lineweight, ltscale };
}
