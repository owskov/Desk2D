import { createId, joinedEntityStyle, recordReplacementSources, type CadDocument, type CadEntity, type DimensionAssocRef,
  type ParametricConstraint, type PolylineEntity } from '@core/index';
import { isWholeEntityFix, pruneOrphanedConstraints, resolveSingleConstraintPointPair } from '@parametric/index';
import { polylineHasWidth } from '@geom/index';
import { editConflict } from './contourTransfer';

interface Split { source: PolylineEntity; pieces: CadEntity[] }

function endpoint({ pieces }: Split, index: number) {
  const end = index === pieces.length;
  return { piece: pieces[end ? index - 1 : index], index: end ? 1 : 0 };
}

function explodedRef(ref: DimensionAssocRef, split: Split): DimensionAssocRef | undefined {
  const i = ref.vertexIndex ?? 0;
  const { piece, index } = endpoint(split, i);
  if (!piece || ref.wallFraction !== undefined) return;
  if (ref.pointRole === 'vertex') return { entityId: piece.id,
    pointRole: piece.type === 'arc' ? (index ? 'end' : 'start') : (index ? 'p2' : 'p1') };
  const reverse = piece.type === 'arc' && piece.clockwise;
  const role = ref.pointRole;
  return { ...ref, entityId: piece.id, vertexIndex: undefined,
    pointRole: reverse && role === 'start' ? 'end' : reverse && role === 'end' ? 'start' : role };
}

function explodeRule(c: ParametricConstraint, splits: Map<string, Split>): ParametricConstraint[] | undefined {
  const split = splits.get(c.entityIds[0]);
  const indices = c.pointIndices ?? [];
  if (split && c.entityIds.length === 1) {
    const { source, pieces } = split;
    if (isWholeEntityFix(c)) return pieces.map((piece, i) => ({
      ...c, id: i ? createId() : c.id, entityIds: [piece.id], pointIndices: undefined,
    }));
    if (c.kind === 'fix') {
      // Both copies of a shared vertex must stay fixed when the edges become independent.
      const rules: ParametricConstraint[] = [];
      for (const [k, i] of indices.entries()) {
        for (const end of [0, 1]) {
          const piece = pieces[i - end] ?? (source.closed && i === 0 && end ? pieces.at(-1) : undefined);
          if (piece) rules.push({ ...c, id: rules.length ? createId() : c.id, entityIds: [piece.id],
            pointIndices: [end], anchorPoints: [c.anchorPoints![k]] });
        }
      }
      return rules.length ? rules : undefined;
    }
    const pair = resolveSingleConstraintPointPair(source, indices[0], indices[1]);
    if (!pair) return;
    const [i, j] = pair;
    const next = (k: number) => (k + 1) % source.vertices.length;
    const edge = next(i) === j ? pieces[i] : next(j) === i ? pieces[j] : undefined;
    if (edge) return [{ ...c, entityIds: [edge.id], pointIndices: edge === pieces[i] ? [0, 1] : [1, 0] }];
    if (!['horizontal', 'vertical', 'distance', 'horizontalDist', 'verticalDist'].includes(c.kind)) return;
    const ends = pair.map(k => endpoint(split, k));
    return [{ ...c, entityIds: ends.map(e => e.piece.id), pointIndices: ends.map(e => e.index) }];
  }
  if (c.entityIds.length !== 2) return;
  const segment = ['parallel', 'perpendicular', 'equal', 'angle', 'collinear'].includes(c.kind);
  if (!segment && !['coincident', 'distance', 'horizontalDist', 'verticalDist', 'horizontal', 'vertical'].includes(c.kind)) return;
  const entityIds = c.entityIds.slice(), pointIndices = indices.slice();
  for (const [k, id] of c.entityIds.entries()) {
    const s = splits.get(id);
    if (!s) continue;
    if (indices[k] === undefined && !segment) return;
    const ep = endpoint(s, indices[k] ?? 0);
    if (!ep.piece) return;
    entityIds[k] = ep.piece.id;
    pointIndices[k] = ep.index;
  }
  return [{ ...c, entityIds, pointIndices }];
}

export function prepareExplosion(doc: CadDocument, replacements: Map<string, CadEntity[]>) {
  const splits = new Map<string, Split>();
  let width = false;
  for (const source of doc.entities) {
    const pieces = replacements.get(source.id);
    if (!pieces) continue;
    if (source.type !== 'polyline') {
      if (doc.constraints?.some(c => c.kind === 'fix' && c.entityIds.includes(source.id))) return editConflict.lock;
      continue;
    }
    if (pieces.length !== source.vertices.length - (source.closed ? 0 : 1)) return editConflict.binding;
    if (polylineHasWidth(source)) width = true;
    const style = joinedEntityStyle(source);
    const styled = pieces.map(e => ({ ...e, ...style, cutListMeta: source.cutListMeta }));
    if (doc.isoLinks?.length) for (const piece of styled) recordReplacementSources(piece, [source.id]);
    splits.set(source.id, { source, pieces: styled });
  }
  const constraints: ParametricConstraint[] = [];
  for (const c of doc.constraints ?? []) {
    const rules = c.entityIds.some(id => splits.has(id)) ? explodeRule(c, splits) : [c];
    if (!rules) return editConflict.binding;
    constraints.push(...rules);
  }
  let failed = false;
  function update(e: CadEntity): CadEntity {
    if (e.type === 'dimension') {
      let dim = e;
      for (const key of ['assocRef1', 'assocRef2', 'assocRef3'] as const) {
        const ref = e[key], split = ref && splits.get(ref.entityId);
        if (!split) continue;
        const moved = explodedRef(ref!, split);
        if (!moved) failed = true;
        dim = { ...dim, [key]: moved };
      }
      return dim;
    }
    if (e.type !== 'hatch' && e.type !== 'gradient') return e;
    const ids = e.associativeIds?.slice();
    const groups = e.loops.map((_, i) => {
      const id = ids?.[i], split = id && splits.get(id);
      if (split && ids) {
        ids[i] = null;
        return split.pieces.map(p => p.id);
      }
      return e.associativeLoopGroups?.[i]?.flatMap(key => splits.get(key)?.pieces.map(p => p.id) ?? [key]) ?? null;
    });
    return { ...e, associativeIds: ids?.some(Boolean) ? ids : undefined, associativeLoopGroups: groups.some(Boolean) ? groups : undefined };
  }
  const added = [...replacements].flatMap(([id, parts]) => splits.get(id)?.pieces ?? parts);
  const entities = [...doc.entities.filter(e => !replacements.has(e.id)).map(update), ...added];
  const layouts = doc.layouts.map(l => l.paperEntities ? { ...l, paperEntities: l.paperEntities.map(update) } : l);
  if (failed) return editConflict.binding;
  return { next: pruneOrphanedConstraints({ ...doc, entities, layouts, constraints: doc.constraints && constraints }), width, added };
}
