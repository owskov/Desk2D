import { describe, expect, it } from 'vitest';
import { pt } from '@geom/index';
import { writeDxf } from '@dxf/index';
import { writeDwgR2000WithReport } from '@dwg/index';
import { deserializeProject, exportDocumentToPdf, serializeProject } from '@export/index';
import { syncAssociativeDimensions } from '@parametric/index';
import {
  addIsoLinkSources,
  explodeEntity,
  explodeInsertOneLevel,
  switchDocumentUnits,
  breakEntityAtPoints,
  breakIsoLink,
  buildIsoLinkMembers,
  commitIsoLink,
  createBlankDocument,
  filletTwoLines,
  getIsoLink,
  ISOLINK_MSG,
  isIsoLinkMember,
  isoLinkMemberIds,
  isoLinkText,
  isoMemberId,
  makeBaseProps,
  previewIsoLink,
  projectEntityToPieces2D,
  removeIsoLinkSources,
  sanitizeIsoLinks,
  scaleEntity,
  selectionUnitKey,
  setIsoLinkProjection,
  stretchEntity,
  switchIsoLinkProjection,
  isoLinkBounds,
  syncIsoLinks,
  translateEntity,
  trimEntityAtPoint,
  type CadDocument,
  type CadEntity,
  type IsoLinkDef,
  type LineEntity,
} from '@core/index';

function add(doc: CadDocument, e: Partial<CadEntity> & { id: string; type: CadEntity['type'] }): CadEntity {
  const ent = { ...makeBaseProps(doc), ...e } as CadEntity;
  doc.entities.push(ent);
  return ent;
}

/** Plate 100 × 50 with two holes. */
function plate(): CadDocument {
  const doc = createBlankDocument('IsoLink', 'mm');
  add(doc, { id: 'b', type: 'line', p1: pt(0, 0), p2: pt(100, 0) });
  add(doc, { id: 'r', type: 'line', p1: pt(100, 0), p2: pt(100, 50) });
  add(doc, { id: 't', type: 'line', p1: pt(100, 50), p2: pt(0, 50) });
  add(doc, { id: 'l', type: 'line', p1: pt(0, 50), p2: pt(0, 0) });
  add(doc, { id: 'h1', type: 'circle', center: pt(25, 25), radius: 5 });
  add(doc, { id: 'h2', type: 'circle', center: pt(75, 25), radius: 8 });
  return doc;
}

const SOURCES = ['b', 'r', 't', 'l', 'h1', 'h2'];

function linked(doc = plate(), ids = SOURCES, mode: IsoLinkDef['mode'] = 'iso-top', offset = pt(200, 0)) {
  const prep = previewIsoLink(doc, ids, mode);
  const made = commitIsoLink(doc, prep.link, offset);
  expect(made.link).toBeDefined();
  return { doc: made.doc, link: made.link! };
}

/** One committed edit, exactly like commitDocChange: the patch, then the sync. */
function commit(prev: CadDocument, patch: (d: CadDocument) => CadDocument) {
  return syncIsoLinks(prev, patch(prev));
}

const mapEntities = (doc: CadDocument, fn: (e: CadEntity) => CadEntity): CadDocument => ({ ...doc, entities: doc.entities.map(fn) });
const byId = (doc: CadDocument, id: string) => doc.entities.find((e) => e.id === id)!;
const members = (doc: CadDocument, linkId: string) => doc.entities.filter((e) => isIsoLinkMember(e, linkId));

function expectedMembers(doc: CadDocument, link: IsoLinkDef) {
  return buildIsoLinkMembers(link, new Map(doc.entities.map((e) => [e.id, e])), doc);
}

describe('ISOLINK — linked view creation', () => {
  it('creates members with deterministic ids, a fixed origin and the placement offset', () => {
    const { doc, link } = linked();
    const m = members(doc, link.id);
    expect(m).toHaveLength(6);
    expect(m.map((e) => e.id)).toEqual(SOURCES.map((s) => isoMemberId(link.id, s, 0)));
    expect(link.sourceOrigin).toEqual({ x: 50, y: 25 });
    expect(link.placementOffset).toEqual({ x: 200, y: 0 });
    // Holes become ellipses; the projection is the ISOPROJECT projection about the fixed origin, then offset.
    const hole = byId(doc, isoMemberId(link.id, 'h1', 0));
    expect(hole.type).toBe('ellipse');
    const ref = projectEntityToPieces2D(byId(doc, 'h1'), { origin: link.sourceOrigin, mode: 'iso-top', cylinderRadius: 100 })[0];
    expect((hole as { center: { x: number } }).center.x).toBeCloseTo((ref as { center: { x: number } }).center.x + 200, 9);
  });

  it('a second sync with nothing changed is a no-op (same document object)', () => {
    const { doc } = linked();
    expect(syncIsoLinks(doc, doc).doc).toBe(doc);
    const touched = { ...doc, entities: [...doc.entities] };
    expect(syncIsoLinks(doc, touched).doc).toBe(touched);
  });
});

describe('ISOLINK — edits of the originals update the view in the same commit', () => {
  it('MOVE one hole: only its member changes, ids stay, the rest of the view does not jump', () => {
    const { doc, link } = linked();
    const before = members(doc, link.id);
    const res = commit(doc, (d) => mapEntities(d, (e) => (e.id === 'h1' ? translateEntity(e, 10, 5) : e)));
    const after = members(res.doc, link.id);
    expect(after.map((e) => e.id)).toEqual(before.map((e) => e.id));
    for (let i = 0; i < before.length; i++) {
      if (before[i].id === isoMemberId(link.id, 'h1', 0)) expect(after[i]).not.toEqual(before[i]);
      else expect(after[i]).toBe(before[i]);
    }
    expect(getIsoLink(res.doc, link.id)!.sourceOrigin).toEqual(link.sourceOrigin);
    expect(after).toEqual(expectedMembers(res.doc, getIsoLink(res.doc, link.id)!));
    expect(res.warnings).toEqual([]);
  });

  it('STRETCH and SCALE of originals regenerate the projection', () => {
    const { doc, link } = linked();
    const stretched = commit(doc, (d) =>
      mapEntities(d, (e) => (e.id === 'r' || e.id === 'b' || e.id === 't' ? stretchEntity(e, { minX: 90, minY: -1, maxX: 110, maxY: 51 }, pt(20, 0)) : e)),
    );
    const l2 = getIsoLink(stretched.doc, link.id)!;
    expect(members(stretched.doc, link.id)).toEqual(expectedMembers(stretched.doc, l2));
    expect((byId(stretched.doc, 'r') as LineEntity).p1.x).toBe(120);
    const scaled = commit(stretched.doc, (d) => mapEntities(d, (e) => (e.id === 'h2' ? scaleEntity(e, pt(75, 25), 2) : e)));
    expect(members(scaled.doc, link.id)).toEqual(expectedMembers(scaled.doc, getIsoLink(scaled.doc, link.id)!));
  });

  it('moving ALL originals together leaves the view where it is', () => {
    const { doc, link } = linked();
    const before = members(doc, link.id);
    const res = commit(doc, (d) => mapEntities(d, (e) => (SOURCES.includes(e.id) ? translateEntity(e, 300, -40) : e)));
    const l2 = getIsoLink(res.doc, link.id)!;
    expect(l2.sourceOrigin).toEqual({ x: 350, y: -15 });
    const after = members(res.doc, link.id);
    for (let i = 0; i < before.length; i++) expect(after[i]).toEqual(before[i]);
  });

  it('a layer change of an original moves its member to that layer', () => {
    const { doc, link } = linked();
    doc.layers.push({ ...doc.layers[0], name: 'HOLES' });
    const res = commit(doc, (d) => mapEntities(d, (e) => (e.id === 'h2' ? { ...e, layer: 'HOLES' } : e)));
    expect(byId(res.doc, isoMemberId(link.id, 'h2', 0)).layer).toBe('HOLES');
  });

  it('deleting one original removes its member; deleting all originals removes the view and the link', () => {
    const { doc, link } = linked();
    const one = commit(doc, (d) => ({ ...d, entities: d.entities.filter((e) => e.id !== 'h1') }));
    expect(members(one.doc, link.id)).toHaveLength(5);
    expect(getIsoLink(one.doc, link.id)!.sourceIds).not.toContain('h1');
    const all = commit(one.doc, (d) => ({ ...d, entities: d.entities.filter((e) => !SOURCES.includes(e.id)) }));
    expect(all.doc.entities).toHaveLength(0);
    expect(all.doc.isoLinks).toBeUndefined();
    expect(all.warnings).toContain(ISOLINK_MSG.sourcesDeleted);
  });

  it('a dimension on the view keeps its reference while the original changes', () => {
    const { doc, link } = linked();
    const edgeId = isoMemberId(link.id, 'b', 0);
    const edge = byId(doc, edgeId) as LineEntity;
    add(doc, {
      id: 'dim', type: 'dimension', dimType: 'aligned', p1: edge.p1, p2: edge.p2, textPos: pt(edge.p1.x, edge.p1.y - 10),
      assocRef1: { entityId: edgeId, pointRole: 'p1' }, assocRef2: { entityId: edgeId, pointRole: 'p2' },
    } as never);
    const res = commit(doc, (d) => mapEntities(d, (e) => (e.id === 'b' ? { ...(e as LineEntity), p2: pt(120, 0) } : e)));
    const synced = syncAssociativeDimensions(res.doc);
    const dim = byId(synced, 'dim') as unknown as { assocRef1: { entityId: string }; p2: { x: number; y: number } };
    expect(dim.assocRef1.entityId).toBe(edgeId);
    const moved = byId(synced, edgeId) as LineEntity;
    expect(dim.p2.x).toBeCloseTo(moved.p2.x, 6);
    expect(dim.p2.y).toBeCloseTo(moved.p2.y, 6);
  });
});

describe('ISOLINK — TRIM / BREAK / FILLET pieces and blocks', () => {
  it('TRIM: the remaining piece of a trimmed original stays in the view', () => {
    const doc = plate();
    add(doc, { id: 'cut', type: 'line', p1: pt(-10, 30), p2: pt(110, 30) });
    const { doc: d0, link } = linked(doc, SOURCES);
    const target = byId(d0, 'r');
    const res0 = trimEntityAtPoint(d0, target, pt(100, 45));
    expect(res0).not.toBeNull();
    const res = commit(d0, (d) => ({
      ...d,
      entities: [...d.entities.filter((e) => !res0!.removeIds.includes(e.id)), ...res0!.addEntities],
    }));
    const l2 = getIsoLink(res.doc, link.id)!;
    for (const piece of res0!.addEntities) expect(l2.sourceIds).toContain(piece.id);
    expect(members(res.doc, link.id)).toEqual(expectedMembers(res.doc, l2));
    expect(l2.sourceIds).not.toContain('cut');
  });

  it('refuses BREAK and TRIM of a one-line view without preventing an explicit erase', () => {
    const { doc, link } = linked(plate(), ['b']);
    const edge = members(doc, link.id)[0] as LineEntity;
    const at = (t: number) => pt(edge.p1.x + (edge.p2.x - edge.p1.x) * t, edge.p1.y + (edge.p2.y - edge.p1.y) * t);
    const mid = at(0.5);
    add(doc, { id: 'tool', type: 'line', p1: pt(mid.x, mid.y - 100), p2: pt(mid.x, mid.y + 100) });
    const kept = doc.entities.filter(e => e.id !== edge.id);
    const broken = breakEntityAtPoints(edge, at(0.4), at(0.6))!;
    const trimmed = trimEntityAtPoint(doc, edge, at(0.8))!;
    for (const pieces of [broken, trimmed.addEntities]) {
      const after = syncIsoLinks(doc, { ...doc, entities: [...kept, ...pieces] });
      expect(after.blockedLinkId).toBe(link.id);
      expect(after.doc).toBe(doc);
    }
    const erased = syncIsoLinks(doc, { ...doc, entities: kept });
    expect(erased.blockedLinkId).toBeUndefined();
    expect(erased.doc.isoLinks).toBeUndefined();
  });

  it.each([false, true])('BREAK propagates through a chain without adopting unrelated edges (reverse=%s)', reverse => {
    const a = linked(plate(), ['b', 'r']);
    const b = linked(a.doc, [isoMemberId(a.link.id, 'b', 0)], 'iso-left');
    const c = linked(b.doc, isoLinkMemberIds(b.doc, b.link.id), 'iso-right');
    const ids = [...c.doc.isoLinks!];
    const parts = breakEntityAtPoints(byId(c.doc, 'b'), pt(40, 0), pt(60, 0))!;
    const after = commit(c.doc, d => ({ ...d, isoLinks: reverse ? ids.reverse() : ids,
      entities: [...d.entities.filter(e => e.id !== 'b'), ...parts] }));
    expect(after.doc.isoLinks).toHaveLength(3);
    const split = parts.map(p => isoMemberId(a.link.id, p.id, 0));
    expect(getIsoLink(after.doc, b.link.id)?.sourceIds).toEqual(split);
    expect(getIsoLink(after.doc, c.link.id)?.sourceIds).toEqual(split.map(id => isoMemberId(b.link.id, id, 0)));
    expect(members(after.doc, c.link.id)).toHaveLength(2);
    expect(after.warnings).toEqual([]);
  });

  it.each([false, true])('BREAK shares both pieces across independent views (reverse=%s)', (reverse) => {
    const first = linked(plate(), ['b']);
    const second = linked(first.doc, ['b'], 'iso-left', pt(-200, 0));
    const doc = { ...second.doc, isoLinks: [...second.doc.isoLinks!] };
    if (reverse) doc.isoLinks.reverse();
    const parts = breakEntityAtPoints(byId(doc, 'b'), pt(40, 0), pt(60, 0))!;
    const after = commit(doc, d => ({ ...d, entities: [...d.entities.filter(e => e.id !== 'b'), ...parts] })).doc;
    for (const l of doc.isoLinks) {
      const current = getIsoLink(after, l.id)!;
      expect(current?.sourceIds).toEqual(parts.map(e => e.id));
      expect(members(after, l.id)).toEqual(expectedMembers(after, current));
    }
  });

  it('adopts a shared fillet in every projection of its two lines', () => {
    const first = linked(plate(), ['b', 'r']);
    const { doc } = linked(first.doc, ['b', 'r'], 'iso-right');
    const f = filletTwoLines(byId(doc, 'b') as LineEntity, byId(doc, 'r') as LineEntity, 10, pt(90, 0), pt(100, 10))!;
    const arc = { ...makeBaseProps(doc), ...f.arc!, id: 'rounding' } as CadEntity;
    const after = commit(doc, d => ({
      ...d, entities: [...d.entities.map(e => e.id === 'b' ? f.updated1 : e.id === 'r' ? f.updated2 : e), arc],
    })).doc;
    for (const l of doc.isoLinks!) expect(getIsoLink(after, l.id)?.sourceIds).toContain(arc.id);
  });

  it.each([false, true])('EXPLODE follows all pieces of the right insert including text and points (one level=%s)', oneLevel => {
    const base = createBlankDocument('Label', 'mm');
    base.blocks.TAG = { name: 'TAG', basePoint: pt(0, 0), description: '', entities: [
      { ...makeBaseProps(base), id: 'l', type: 'line', p1: pt(0, 0), p2: pt(50, 0) },
      { ...makeBaseProps(base), id: 't', type: 'text', position: pt(5, 5), text: 'ABC', height: 3, rotation: 0, align: 'left' },
      { ...makeBaseProps(base), id: 'p', type: 'point', position: pt(10, 4) },
    ] };
    for (const id of ['ins', 'other']) {
      add(base, { id, type: 'insert', blockName: 'TAG', position: pt(10, 4), rotation: 0.5, scaleX: 1, scaleY: 1 });
    }
    const { doc, link } = linked(base, ['ins']);
    const explode = (id: string) => {
      const ins = byId(doc, id);
      if (ins.type !== 'insert') throw Error('expected insert');
      return oneLevel ? explodeInsertOneLevel(ins, doc).entities : explodeEntity(ins, doc)!;
    };
    const parts = explode('ins');
    const after = commit(doc, d => ({ ...d, entities: [...members(doc, link.id), ...parts, ...explode('other')] })).doc;
    expect(members(after, link.id).map(e => e.type)).toEqual(['line', 'text', 'point']);
    expect(getIsoLink(after, link.id)?.sourceIds).toEqual(parts.map(e => e.id));
    const updated = commit(after, d => mapEntities(d, e => e.id === parts[1].id && e.type === 'text' ? { ...e, text: 'DEF' } : e));
    expect(members(updated.doc, link.id).some(e => e.type === 'text' && e.text === 'DEF')).toBe(true);
  });

  it('EXPLODE of a rotated ellipse block keeps the new ellipse linked', () => {
    const base = createBlankDocument('Ellipse', 'mm');
    base.blocks.OVAL = { name: 'OVAL', basePoint: pt(0, 0), description: '', entities: [
      { ...makeBaseProps(base), id: 'e', type: 'ellipse', center: pt(30, 20), rx: 10, ry: 5, rotation: 0.3 },
    ] };
    add(base, { id: 'ins', type: 'insert', blockName: 'OVAL', position: pt(10, 4), rotation: 0.5, scaleX: 1, scaleY: 1 });
    const { doc, link } = linked(base, ['ins']);
    const parts = explodeEntity(byId(doc, 'ins'), doc)!;
    expect(parts.map(e => e.type)).toEqual(['ellipse']);
    const after = commit(doc, d => ({ ...d, entities: [...d.entities.filter(e => e.id !== 'ins'), ...parts] })).doc;
    expect(getIsoLink(after, link.id)?.sourceIds).toEqual([parts[0].id]);
    const moved = commit(after, d => mapEntities(d, e => e.id === parts[0].id ? translateEntity(e, 8, 0) : e)).doc;
    expect(members(moved, link.id)).toEqual(expectedMembers(moved, getIsoLink(moved, link.id)!));
  });

  it.each(['cm', 'm', 'in'] as const)('scales the projection metadata with the drawing in %s', unit => {
    const { doc, link } = linked(plate(), ['b'], 'cylinder', pt(200, 10));
    const renamed = switchDocumentUnits(doc, unit, false).doc;
    expect(syncIsoLinks(doc, renamed).doc.isoLinks).toEqual(doc.isoLinks);
    const { doc: scaled, scaleFactor: k } = switchDocumentUnits(doc, unit);
    const res = syncIsoLinks(doc, scaled);
    expect(res.blockedLinkId).toBeUndefined();
    expect(res.doc.settings.units).toBe(unit);
    const l = getIsoLink(res.doc, link.id)!;
    expect(l.sourceOrigin.x).toBeCloseTo(link.sourceOrigin.x * k);
    expect(l.placementOffset.x).toBeCloseTo(200 * k);
    expect(l.placementOffset.y).toBeCloseTo(10 * k);
    expect(l.cylinderRadius).toBeCloseTo((link.cylinderRadius ?? 100) * k);
    expect(members(res.doc, link.id)).toHaveLength(members(doc, link.id).length);
    const roundtrip = syncIsoLinks(res.doc, switchDocumentUnits(res.doc, 'mm').doc).doc;
    expect(getIsoLink(roundtrip, link.id)?.placementOffset.x).toBeCloseTo(200);
  });

  it('BREAK: both halves of a broken original are adopted', () => {
    const { doc, link } = linked();
    const pieces = breakEntityAtPoints(byId(doc, 'b'), pt(40, 0), pt(60, 0))!;
    expect(pieces.length).toBe(2);
    const res = commit(doc, (d) => ({ ...d, entities: [...d.entities.filter((e) => e.id !== 'b'), ...pieces] }));
    const l2 = getIsoLink(res.doc, link.id)!;
    expect(l2.sourceIds).toEqual(expect.arrayContaining(pieces.map((p) => p.id)));
    expect(members(res.doc, link.id)).toHaveLength(7);
  });

  it('FILLET: the new rounding arc between two originals is adopted (ellipse arc in the view)', () => {
    const { doc, link } = linked();
    const f = filletTwoLines(byId(doc, 'b') as LineEntity, byId(doc, 'r') as LineEntity, 10, pt(90, 0), pt(100, 10))!;
    expect(f.arc).not.toBeNull();
    const arc = { ...makeBaseProps(doc), ...f.arc!, id: 'arc1' } as CadEntity;
    const res = commit(doc, (d) => ({
      ...d,
      entities: [...d.entities.map((e) => (e.id === 'b' ? f.updated1 : e.id === 'r' ? f.updated2 : e)), arc],
    }));
    const l2 = getIsoLink(res.doc, link.id)!;
    expect(l2.sourceIds).toContain('arc1');
    const arcMember = byId(res.doc, isoMemberId(link.id, 'arc1', 0));
    expect(arcMember.type).toBe('ellipse');
  });

  it('a new unrelated object is NOT adopted', () => {
    const { doc, link } = linked();
    const res = commit(doc, (d) => ({ ...d, entities: [...d.entities, { ...makeBaseProps(d), id: 'free', type: 'circle', center: pt(500, 500), radius: 3 } as CadEntity] }));
    expect(getIsoLink(res.doc, link.id)!.sourceIds).not.toContain('free');
  });

  it('block originals: a new hole saved in the block updates the view', () => {
    const doc = createBlankDocument('IsoLinkBlock', 'mm');
    doc.blocks.PLATE = {
      name: 'PLATE', basePoint: pt(0, 0),
      entities: [{ ...makeBaseProps(doc), id: 'pb', type: 'polyline', closed: true, vertices: [pt(0, 0), pt(80, 0), pt(80, 40), pt(0, 40)] } as CadEntity],
    } as never;
    add(doc, { id: 'ins', type: 'insert', blockName: 'PLATE', position: pt(10, 10), rotation: 0, scaleX: 1, scaleY: 1 } as never);
    const { doc: d0, link } = linked(doc, ['ins']);
    expect(members(d0, link.id)).toHaveLength(1);
    const res = commit(d0, (d) => ({
      ...d,
      blocks: {
        ...d.blocks,
        PLATE: { ...d.blocks.PLATE, entities: [...d.blocks.PLATE.entities, { ...makeBaseProps(d), id: 'hole', type: 'circle', center: pt(40, 20), radius: 6 } as CadEntity] },
      },
    }));
    const m = members(res.doc, link.id);
    expect(m.map((e) => e.id)).toEqual([isoMemberId(link.id, 'ins', 0), isoMemberId(link.id, 'ins', 1)]);
    expect(m[1].type).toBe('ellipse');
  });
});

describe('ISOLINK — editing the view itself', () => {
  it('moving the WHOLE view keeps the link and only changes the placement offset', () => {
    const { doc, link } = linked();
    const ids = new Set(isoLinkMemberIds(doc, link.id));
    const res = commit(doc, (d) => mapEntities(d, (e) => (ids.has(e.id) ? translateEntity(e, 0, 80) : e)));
    expect(res.warnings).toEqual([]);
    const l2 = getIsoLink(res.doc, link.id)!;
    expect(l2.placementOffset.x).toBeCloseTo(200, 9);
    expect(l2.placementOffset.y).toBeCloseTo(80, 9);
    // …and later edits of the originals still update the moved view in its new place.
    const next = commit(res.doc, (d) => mapEntities(d, (e) => (e.id === 'h1' ? translateEntity(e, 5, 0) : e)));
    expect(members(next.doc, link.id)).toEqual(expectedMembers(next.doc, getIsoLink(next.doc, link.id)!));
  });

  it('moving the originals and the view together moves both by the same distance', () => {
    const { doc, link } = linked();
    const ids = new Set([...SOURCES, ...isoLinkMemberIds(doc, link.id)]);
    const before = members(doc, link.id);
    const res = commit(doc, (d) => mapEntities(d, (e) => (ids.has(e.id) ? translateEntity(e, 30, 30) : e)));
    const after = members(res.doc, link.id);
    expect(res.warnings).toEqual([]);
    for (let i = 0; i < before.length; i++) expect(after[i]).toEqual(translateEntity(before[i], 30, 30));
  });

  it('a partial edit of the view is undone with a warning and offers the link actions', () => {
    const { doc, link } = linked();
    const id = isoMemberId(link.id, 'h1', 0);
    const before = members(doc, link.id);
    const moved = commit(doc, (d) => mapEntities(d, (e) => (e.id === id ? translateEntity(e, 4, 4) : e)));
    expect(moved.warnings).toContain(ISOLINK_MSG.blocked);
    expect(moved.blockedLinkId).toBe(link.id);
    expect(moved.doc).toBe(doc); // A rejected edit must not create an empty undo step.
    expect(members(moved.doc, link.id)).toEqual(before);
    const recolored = commit(doc, (d) => mapEntities(d, (e) => (e.id === id ? { ...e, color: '#ff0000' } : e)));
    expect(recolored.blockedLinkId).toBe(link.id);
    expect(byId(recolored.doc, id).color).toBe(before.find((e) => e.id === id)!.color);
    const erasedOne = commit(doc, (d) => ({ ...d, entities: d.entities.filter((e) => e.id !== id) }));
    expect(members(erasedOne.doc, link.id)).toEqual(before);
  });

  it('deleting the whole view removes the link and keeps the originals', () => {
    const { doc, link } = linked();
    const res = commit(doc, (d) => ({ ...d, entities: d.entities.filter((e) => !isIsoLinkMember(e)) }));
    expect(res.doc.isoLinks).toBeUndefined();
    expect(res.doc.entities.map((e) => e.id)).toEqual(SOURCES);
    expect(res.warnings).toContain(ISOLINK_MSG.viewDeleted);
  });

  it('a COPY of a view object is a free object (marker removed)', () => {
    const { doc, link } = linked();
    const src = byId(doc, isoMemberId(link.id, 'h2', 0));
    const res = commit(doc, (d) => ({ ...d, entities: [...d.entities, { ...translateEntity(src, 0, 100), id: 'copy1' }] }));
    expect(byId(res.doc, 'copy1').isoLinkId).toBeUndefined();
    expect(members(res.doc, link.id)).toHaveLength(6);
    expect(res.warnings).toContain('ISOLINK: 1 copied object is ordinary geometry — only the original iso view stays linked.');
    // an edit that copies nothing says nothing about copies
    expect(commit(doc, (d) => ({ ...d })).warnings.some((w) => w.includes('copied'))).toBe(false);
  });
});

describe('ISOLINK — link actions and the cycle guard', () => {
  it('Switch projection keeps ids and the placement; Break link leaves plain geometry', () => {
    const { doc, link } = linked();
    const ids = isoLinkMemberIds(doc, link.id);
    const left = setIsoLinkProjection(doc, link.id, 'iso-left');
    expect(getIsoLink(left, link.id)!.mode).toBe('iso-left');
    expect(isoLinkMemberIds(left, link.id)).toEqual(ids);
    expect(syncIsoLinks(doc, left).doc.entities).toEqual(left.entities);
    const broken = breakIsoLink(left, link.id);
    expect(broken.isoLinks).toBeUndefined();
    expect(broken.entities.some((e) => e.isoLinkId)).toBe(false);
    expect(broken.entities.map((e) => e.id)).toEqual(left.entities.map((e) => e.id));
  });

  it('Add originals (a new hole) and Remove originals; the last original cannot be removed', () => {
    const { doc, link } = linked();
    add(doc, { id: 'h3', type: 'circle', center: pt(50, 40), radius: 3 });
    const added = addIsoLinkSources(doc, link.id, ['h3']);
    expect(added.changed).toBe(1);
    expect(byId(added.doc, isoMemberId(link.id, 'h3', 0)).type).toBe('ellipse');
    const removed = removeIsoLinkSources(added.doc, link.id, ['h1', 'h3']);
    expect(removed.changed).toBe(2);
    expect(members(removed.doc, link.id)).toHaveLength(5);
    const none = removeIsoLinkSources(removed.doc, link.id, getIsoLink(removed.doc, link.id)!.sourceIds);
    expect(none.changed).toBe(0);
    expect(none.refused.join(' ')).toMatch(/at least one original/);
  });

  it.each([true, false])('drops absent sources through a chain in the same commit (last source=%s)', last => {
    const a = linked(plate(), ['b']);
    const b = linked(a.doc, [...isoLinkMemberIds(a.doc, a.link.id), ...(last ? [] : ['t'])], 'iso-left');
    const c = linked(b.doc, isoLinkMemberIds(b.doc, b.link.id), 'iso-right');
    const res = commit(c.doc, d => ({ ...d, isoLinks: [...d.isoLinks!].reverse(), entities: d.entities.filter(e => e.id !== 'b') }));
    const ids = new Set(res.doc.entities.map(e => e.id));
    for (const link of res.doc.isoLinks ?? []) expect(link.sourceIds.every(id => ids.has(id))).toBe(true);
    expect(res.doc.isoLinks ?? []).toHaveLength(last ? 0 : 2);
    expect(res.doc.entities.filter(e => e.isoLinkId)).toHaveLength(last ? 0 : 2);
    expect(syncIsoLinks(res.doc, res.doc).doc).toBe(res.doc);
  });

  it('chains are allowed, loops are refused, and a hand-made loop never hangs the sync', () => {
    const a = linked();
    const prepB = previewIsoLink(a.doc, isoLinkMemberIds(a.doc, a.link.id), 'iso-right');
    const b = commitIsoLink(a.doc, prepB.link, pt(0, 300));
    expect(b.link).toBeDefined();
    // Editing an original of A updates A, and B (made from A) follows in the same commit.
    const res = commit(b.doc, (d) => mapEntities(d, (e) => (e.id === 'h1' ? translateEntity(e, 5, 5) : e)));
    expect(members(res.doc, b.link!.id)).toEqual(expectedMembers(res.doc, getIsoLink(res.doc, b.link!.id)!));
    // A cannot use B's objects as originals.
    const loop = addIsoLinkSources(b.doc, a.link.id, isoLinkMemberIds(b.doc, b.link!.id));
    expect(loop.changed).toBe(0);
    expect(loop.refused.join(' ')).toMatch(/loop/);
    // A file with a loop: reported, not regenerated, no crash.
    const bad = { ...b.doc, isoLinks: b.doc.isoLinks!.map((l) => (l.id === a.link.id ? { ...l, sourceIds: [...l.sourceIds, ...isoLinkMemberIds(b.doc, b.link!.id)] } : l)) };
    const out = syncIsoLinks(b.doc, bad);
    expect(out.warnings).toContain(ISOLINK_MSG.cycle);
  });
});

describe('ISOLINK — files: .f2d keeps the link, DXF / DWG / PDF contain plain 2D only', () => {
  it('.f2d round-trip keeps link and members, and the reopened link still updates', () => {
    const { doc, link } = linked();
    const back = deserializeProject(serializeProject(doc));
    expect(back.isoLinks).toEqual(doc.isoLinks);
    expect(isoLinkMemberIds(back, link.id)).toEqual(isoLinkMemberIds(doc, link.id));
    const res = commit(back, (d) => mapEntities(d, (e) => (e.id === 'h2' ? translateEntity(e, -10, 0) : e)));
    expect(members(res.doc, link.id)).toEqual(expectedMembers(res.doc, getIsoLink(res.doc, link.id)!));
  });

  it('malformed links in a file are dropped, the drawing still opens', () => {
    expect(sanitizeIsoLinks([{ id: 'x', mode: 'nope', sourceIds: [], sourceOrigin: pt(0, 0), placementOffset: pt(0, 0) }, 5, null])).toBeUndefined();
    const { doc } = linked();
    const json = JSON.parse(serializeProject(doc));
    json.document.isoLinks.push({ id: 'bad', mode: 'iso-top', sourceIds: 'h1', sourceOrigin: { x: 'a' }, placementOffset: {} });
    const back = deserializeProject(JSON.stringify(json));
    expect(back.isoLinks).toHaveLength(1);
  });

  it('DXF, DWG and PDF exports do not leak the link', () => {
    const { doc, link } = linked();
    const dxf = writeDxf(doc);
    expect(dxf).not.toContain(link.id);
    expect(dxf).not.toMatch(/isoLink/i);
    expect((dxf.match(/\nELLIPSE\r?\n/g) ?? []).length).toBe(2);
    const dwg = writeDwgR2000WithReport(doc).bytes;
    const dwgText = Array.from(dwg, (c) => String.fromCharCode(c)).join('');
    expect(dwgText).not.toContain(link.id);
    expect(dwgText).not.toMatch(/isoLink/i);
    const pdf = exportDocumentToPdf(doc, doc.layouts[0]);
    const pdfText = Array.from(pdf, (c) => String.fromCharCode(c)).join('');
    expect(pdfText).not.toContain(link.id);
    expect(pdfText.startsWith('%PDF')).toBe(true);
  });
});

describe('ISOLINK — one view picks as one unit, and the side effects are explained', () => {
  it('a view member picks as its whole view; originals and free objects pick alone; groups keep their group', () => {
    const { doc, link } = linked();
    const keys = members(doc, link.id).map((m) => selectionUnitKey(m));
    expect(new Set(keys).size).toBe(1);
    expect(keys[0]).toBe(`isolink:${link.id}`);
    expect(selectionUnitKey(byId(doc, 'h1'))).toBeUndefined();
    expect(selectionUnitKey({ ...byId(doc, 'h1'), groupId: 'g1' })).toBe('g1');
    // A copy of a member is a free object, not part of the view.
    expect(selectionUnitKey({ ...members(doc, link.id)[0], id: 'copy1' })).toBeUndefined();
  });

  it('ERASE of an original says the view changed too; BREAK (pieces adopted) does not', () => {
    const { doc } = linked();
    const erased = commit(doc, (d) => ({ ...d, entities: d.entities.filter((e) => e.id !== 'h1') }));
    expect(erased.warnings).toContain(isoLinkText('originalsDropped', { n: 1 }));
    expect(erased.warnings[0]).toBe('ISOLINK: The linked iso view was updated too — 1 deleted original is no longer shown.');
    const pieces = breakEntityAtPoints(byId(doc, 'b'), pt(40, 0), pt(60, 0))!;
    const broken = commit(doc, (d) => ({ ...d, entities: [...d.entities.filter((e) => e.id !== 'b'), ...pieces] }));
    expect(broken.warnings).toEqual([]);
  });

  it('a new dimension attached to the view says it shows the drawn length (once, only when placed)', () => {
    const { doc, link } = linked();
    const edgeId = isoMemberId(link.id, 'b', 0);
    const edge = byId(doc, edgeId) as LineEntity;
    const dim = {
      ...makeBaseProps(doc), id: 'dim', type: 'dimension', dimType: 'aligned', p1: edge.p1, p2: edge.p2, textPos: pt(edge.p1.x, edge.p1.y - 10),
      assocRef1: { entityId: edgeId, pointRole: 'p1' }, assocRef2: { entityId: edgeId, pointRole: 'p2' },
    } as unknown as CadEntity;
    const placed = commit(doc, (d) => ({ ...d, entities: [...d.entities, dim] }));
    expect(placed.warnings).toEqual([isoLinkText('dimOnView')]);
    const later = commit(placed.doc, (d) => mapEntities(d, (e) => (e.id === 'h1' ? translateEntity(e, 2, 0) : e)));
    expect(later.warnings).toEqual([]);
    // A dimension on an original says nothing.
    const onOriginal = { ...dim, id: 'dim2', assocRef1: { entityId: 'b', pointRole: 'p1' }, assocRef2: { entityId: 'b', pointRole: 'p2' } } as unknown as CadEntity;
    expect(commit(doc, (d) => ({ ...d, entities: [...d.entities, onOriginal] })).warnings).toEqual([]);
  });
});

describe('ISOLINK — a blocked edit of the view leaves nothing behind; new objects get a hint', () => {
  const along = (l: LineEntity, t: number) => pt(l.p1.x + (l.p2.x - l.p1.x) * t, l.p1.y + (l.p2.y - l.p1.y) * t);

  it('FILLET on two lines of the view is undone completely: no stray arc, the view is unchanged', () => {
    const { doc, link } = linked();
    const m1 = byId(doc, isoMemberId(link.id, 'b', 0)) as LineEntity;
    const m2 = byId(doc, isoMemberId(link.id, 'r', 0)) as LineEntity;
    const f = filletTwoLines(m1, m2, 5, along(m1, 0.9), along(m2, 0.1))!;
    expect(f.arc).not.toBeNull();
    const arc = { ...makeBaseProps(doc), ...f.arc!, id: 'strayArc' } as CadEntity;
    const res = commit(doc, (d) => ({
      ...d,
      entities: [...d.entities.map((e) => (e.id === m1.id ? f.updated1 : e.id === m2.id ? f.updated2 : e)), arc],
    }));
    expect(res.blockedLinkId).toBe(link.id);
    expect(res.doc.entities.some((e) => e.id === 'strayArc')).toBe(false);
    expect(res.doc.entities).toHaveLength(doc.entities.length);
    expect(members(res.doc, link.id)).toEqual(members(doc, link.id));
  });

  it('TRIM / BREAK on a view line is undone completely: the extra piece goes too', () => {
    const { doc, link } = linked();
    const m1 = byId(doc, isoMemberId(link.id, 'b', 0)) as LineEntity;
    const half = { ...m1, p2: along(m1, 0.4) } as CadEntity;
    const piece = { ...m1, id: 'piece2', p1: along(m1, 0.6) } as CadEntity;
    const res = commit(doc, (d) => ({ ...d, entities: [...d.entities.map((e) => (e.id === m1.id ? half : e)), piece] }));
    expect(res.blockedLinkId).toBe(link.id);
    expect(res.doc.entities.some((e) => e.id === 'piece2')).toBe(false);
    expect(members(res.doc, link.id)).toEqual(members(doc, link.id));
  });

  it('a COPY of a view line (view unchanged) is still kept as a free object', () => {
    const { doc, link } = linked();
    const m1 = byId(doc, isoMemberId(link.id, 'b', 0));
    const res = commit(doc, (d) => ({ ...d, entities: [...d.entities, { ...translateEntity(m1, 0, 100), id: 'copy9' }] }));
    expect(res.blockedLinkId).toBeUndefined();
    const copy = byId(res.doc, 'copy9');
    expect(copy).toBeDefined();
    expect(copy.isoLinkId).toBeUndefined();
  });

  it('a new hole drawn inside a linked part gets a hint to use Add originals; one drawn elsewhere does not', () => {
    const { doc } = linked();
    const hole = { ...makeBaseProps(doc), id: 'h3', type: 'circle', center: pt(50, 40), radius: 3 } as CadEntity;
    const inside = commit(doc, (d) => ({ ...d, entities: [...d.entities, hole] }));
    expect(inside.warnings).toEqual([isoLinkText('notInView')]);
    const far = { ...hole, id: 'h4', center: pt(500, 500) } as CadEntity;
    expect(commit(doc, (d) => ({ ...d, entities: [...d.entities, far] })).warnings).toEqual([]);
  });
});

describe('ISOLINK — switching projection keeps the view beside its originals', () => {
  const overlap = (a: { minX: number; maxX: number; minY: number; maxY: number }, b: typeof a) =>
    a.minX < b.maxX && a.maxX > b.minX && a.minY < b.maxY && a.maxY > b.minY;

  it('a view placed just right of the part never lands on it after a switch, for every projection', () => {
    // Placed close beside the part (gap 10): taller / wider projections would reach back over it.
    const { doc, link } = linked(plate(), SOURCES, 'iso-top', pt(0, 0));
    const b0 = isoLinkBounds(doc, link.id)!;
    const shift = b0.sources.maxX + 10 - b0.view.minX;
    const placed = syncIsoLinks(doc, { ...doc, entities: doc.entities.map((e) => (isIsoLinkMember(e, link.id) ? translateEntity(e, shift, 0) : e)) }).doc;
    for (const mode of ['iso-left', 'iso-right', 'dimetric', 'cabinet', 'cavalier', 'cylinder'] as const) {
      const next = switchIsoLinkProjection(placed, link.id, mode);
      const b = isoLinkBounds(next, link.id)!;
      expect(getIsoLink(next, link.id)!.mode).toBe(mode);
      expect(overlap(b.view, b.sources), mode).toBe(false);
      expect(b.view.minX, mode).toBeGreaterThan(b.sources.maxX); // still on the right-hand side
      expect(syncIsoLinks(next, next).doc).toBe(next); // members are already up to date
    }
  });

  it('a view far from the part keeps its centre', () => {
    const { doc, link } = linked();
    const before = isoLinkBounds(doc, link.id)!.view;
    const after = isoLinkBounds(switchIsoLinkProjection(doc, link.id, 'iso-left'), link.id)!.view;
    expect((after.minX + after.maxX) / 2).toBeCloseTo((before.minX + before.maxX) / 2, 6);
    expect((after.minY + after.maxY) / 2).toBeCloseTo((before.minY + before.maxY) / 2, 6);
  });
});

describe('ISOLINK — the same in mm, cm, m and inches', () => {
  const UNITS = [['mm', 1], ['cm', 0.1], ['m', 0.001], ['in', 0.04]] as const;
  for (const [unit, k] of UNITS) {
    it(`${unit}: the view follows a moved and scaled hole, .f2d keeps the link and units, DXF / DWG / PDF stay plain 2D`, () => {
      const doc = createBlankDocument(`IsoLink-${unit}`, unit);
      add(doc, { id: 'b', type: 'line', p1: pt(0, 0), p2: pt(100 * k, 0) });
      add(doc, { id: 'r', type: 'line', p1: pt(100 * k, 0), p2: pt(100 * k, 50 * k) });
      add(doc, { id: 'h1', type: 'circle', center: pt(25 * k, 25 * k), radius: 5 * k });
      const { doc: made, link } = linked(doc, ['b', 'r', 'h1'], 'iso-top', pt(200 * k, 0));
      const memberBefore = byId(made, isoMemberId(link.id, 'h1', 0)) as Extract<CadEntity, { type: 'ellipse' }>;
      const movedRes = commit(made, (d) => mapEntities(d, (e) => (e.id === 'h1' ? translateEntity(e, 10 * k, 0) : e)));
      const scaledRes = commit(movedRes.doc, (d) => mapEntities(d, (e) => (e.id === 'h1' ? scaleEntity(e, pt(35 * k, 25 * k), 2) : e)));
      const after = scaledRes.doc;
      const l2 = getIsoLink(after, link.id)!;
      expect(members(after, link.id)).toEqual(expectedMembers(after, l2));
      const memberAfter = byId(after, isoMemberId(link.id, 'h1', 0)) as Extract<CadEntity, { type: 'ellipse' }>;
      expect(memberAfter.rx).toBeCloseTo(2 * memberBefore.rx, 9);
      expect(Math.hypot(memberAfter.center.x - memberBefore.center.x, memberAfter.center.y - memberBefore.center.y)).toBeGreaterThan(5 * k);
      expect(movedRes.warnings).toEqual([]);
      expect(scaledRes.warnings).toEqual([]);

      const back = deserializeProject(serializeProject(after));
      expect(back.settings.units).toBe(unit);
      expect(back.isoLinks).toEqual(after.isoLinks);
      expect(isoLinkMemberIds(back, link.id)).toEqual(isoLinkMemberIds(after, link.id));

      const dxf = writeDxf(after);
      expect(dxf).not.toContain(link.id);
      expect(dxf).not.toMatch(/isoLink/i);
      const dwgText = Array.from(writeDwgR2000WithReport(after).bytes, (c) => String.fromCharCode(c)).join('');
      expect(dwgText).not.toContain(link.id);
      const pdfText = Array.from(exportDocumentToPdf(after, after.layouts[0]), (c) => String.fromCharCode(c)).join('');
      expect(pdfText).not.toContain(link.id);
    });
  }
});
