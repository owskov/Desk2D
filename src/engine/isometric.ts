import { angleBetweenPoints, DEG2RAD, dist, type Point2D } from '@geom/index';
import {
  effectiveLinearRotation, isEntityLocked, makeBaseProps,
  type CadDocument, type CadEntity, type DimensionEntity,
} from '@core/index';
import type { ActiveCommandState, CommandActionResult } from './commandRunner';

export function isoEllipse(doc: CadDocument, center: Point2D, size: number | Point2D, diameter = false) {
  const plane = doc.settings.isoplane;
  const rotation = (plane === 'right' ? 60 : plane === 'left' ? 120 : 0) * DEG2RAD;
  const a = Math.sqrt(1.5), b = Math.SQRT1_2;
  let radius: number;
  if (typeof size === 'number') {
    radius = size;
  } else {
    // Undo the isometric projection so a snapped rim point lies on the preview, even off-axis.
    const dx = size.x - center.x, dy = size.y - center.y;
    const c = Math.cos(rotation), s = Math.sin(rotation);
    radius = Math.hypot((dx * c + dy * s) / a, (dy * c - dx * s) / b);
  }
  if (diameter) radius /= 2;
  if (!Number.isFinite(radius * a) || radius * b < 1e-4) return null;
  return { ...makeBaseProps(doc), type: 'ellipse' as const, center, rx: radius * a, ry: radius * b, rotation };
}

export function finishIso(state: ActiveCommandState, e: ReturnType<typeof isoEllipse>): CommandActionResult {
  if (!e) return { nextState: state, logs: ['ELLIPSE: Major and minor axis radii must be greater than 0.'] };
  return {
    nextState: null, pushUndo: true,
    docPatch: d => ({ ...d, entities: [...d.entities, e] }),
    logs: ['ELLIPSE: Isocircle created.'],
  };
}

export function canSkew(e: CadEntity, doc: CadDocument): e is DimensionEntity {
  return e.type === 'dimension' && (e.dimType === 'linear' || e.dimType === 'aligned') && !isEntityLocked(e, doc);
}

export function dimEdit(ids: string[], oblique = false): CommandActionResult {
  const pick = ids.length === 0;
  const options = oblique ? [] : [{ label: 'Oblique', keyword: 'O' }];
  if (!pick) {
    options.push(...['30', '90', '150'].map(keyword => ({ label: keyword + '°', keyword })),
      { label: 'Perpendicular', keyword: 'P' });
  }
  return {
    nextState: {
      name: 'DIMEDIT', step: pick ? 0 : 1, entityIds: ids, points: [], options,
      prompt: pick ? 'DIMEDIT Pick an unlocked linear or aligned dimension:'
        : 'DIMEDIT Enter the extension line angle or pick two points:',
    },
    selection: new Set(ids),
  };
}

export function skewDimensions(state: ActiveCommandState, doc: CadDocument, angle: number | null): CommandActionResult {
  const ids = new Set(state.entityIds);
  const edits = new Map<string, number | undefined>();
  for (const e of doc.entities) {
    if (!ids.has(e.id) || !canSkew(e, doc)) continue;
    const axis = e.dimType === 'linear' ? effectiveLinearRotation(e) : angleBetweenPoints(e.p1, e.p2);
    const relative = angle === null ? Math.PI / 2 : ((angle - axis) % Math.PI + Math.PI) % Math.PI;
    if (!Number.isFinite(relative) || Math.abs(Math.sin(relative)) < 1e-8 || dist(e.p1, e.p2) < 1e-9) {
      return { ...dimEdit([...ids], true), logs: ['DIMEDIT: Choose a direction different from the dimension line.'] };
    }
    edits.set(e.id, Math.abs(relative - Math.PI / 2) < 1e-10 ? undefined : relative);
  }
  if (!edits.size) return dimEdit([], true);
  return {
    nextState: null, pushUndo: true, selection: new Set(edits.keys()),
    docPatch: d => ({ ...d, entities: d.entities.map(e => edits.has(e.id) ? { ...e, extensionAngle: edits.get(e.id) } : e) }),
    logs: ['DIMEDIT: Extension lines updated.'],
  };
}
