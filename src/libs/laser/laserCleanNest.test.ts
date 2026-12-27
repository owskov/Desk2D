/**
 * core-laserrens-01 (TEAM 92's find): Nest → Transfer to drawing → Laser Clean must not cut every part twice, nor the
 * edge of the remnant the parts were laid on. With nested sheets in the drawing Laser Clean takes the sheets only by
 * default (the same tags as the DXF export), engraving and bend lines that travel with a part stay with it, Apply never
 * touches the originals, and a reopened DXF without the tags is reported instead of guessed. Synthetic drawings only.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CadEntity, type LineEntity, type PolylineEntity, type CircleEntity } from '@core/index';
import { pt } from '@geom/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { nestParts2D, type NestOptions } from '../cam/nestingEngine';
import { resolveNestRemnant } from '../cam/nestRemnant';
import { applyLaserCleanupToDocument, cleanDocumentForLaser, getDefaultLaserProfile, parseDxfForLaser, planLaserCleanupApply, writeLaserDxf } from './laserCleanup';
import { laserDrawingScope, laserNestScope, laserNestSelectionDoubles, laserNestTagsMissing } from './laserNestScope';

const rect = (doc: CadDocument, x: number, y: number, w: number, h: number, layer = 'KONTUR'): PolylineEntity => ({
  ...makeBaseProps(doc), id: createId(), layer, type: 'polyline', closed: true, vertices: [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)],
});
const circle = (doc: CadDocument, cx: number, cy: number, r: number): CircleEntity => ({ ...makeBaseProps(doc), id: createId(), layer: 'KONTUR', type: 'circle', center: pt(cx, cy), radius: r });
const line = (doc: CadDocument, a: [number, number], b: [number, number], layer: string): LineEntity => ({ ...makeBaseProps(doc), id: createId(), layer, type: 'line', p1: pt(...a), p2: pt(...b) });

const UI: Partial<NestOptions> = { spacing: 5, quality: 'fast', timeBudgetMs: 2000, attachMarkings: true, excludeNonCuttingLayers: true, origin: { x: 400, y: 0 } };

/** Bracket 100 × 60 with a Ø20 hole and an engraved line (GRAVERING), and a plate 50 × 40. */
function partsDoc() {
  const doc = createBlankDocument('mm');
  doc.layers.push({ ...doc.layers[0], name: 'KONTUR' }, { ...doc.layers[0], name: 'GRAVERING' });
  const a = rect(doc, 0, 0, 100, 60);
  const hole = circle(doc, 30, 30, 10);
  const engrave = line(doc, [60, 20], [90, 20], 'GRAVERING');
  const b = rect(doc, 0, 100, 50, 40);
  doc.entities.push(a, hole, engrave, b);
  return { doc, a, hole, engrave, b };
}

/** Laser Clean of the open drawing as the studio does it: the scope it opens with, cleaned and written to a file. */
function laserFile(doc: CadDocument, scope: string[] | null) {
  const profile = getDefaultLaserProfile();
  const res = cleanDocumentForLaser(doc, profile, { scopeIds: scope ? new Set(scope) : null });
  const saved = parseDxfForLaser(writeLaserDxf(res, profile.output, 'nest').text, 'nest_laser.dxf').doc;
  const cut = saved.entities.filter((e) => e.layer.toUpperCase() === 'CUT');
  const closed = cut.filter((e) => e.type === 'circle' || (e.type === 'polyline' && e.closed));
  const size = (e: CadEntity) => {
    if (e.type === 'circle') return `circle r${Math.round(e.radius)}`;
    if (e.type !== 'polyline') return e.type;
    const xs = e.vertices.map((v) => v.x);
    const ys = e.vertices.map((v) => v.y);
    const w = Math.round(Math.max(...xs) - Math.min(...xs));
    const h = Math.round(Math.max(...ys) - Math.min(...ys));
    return `rect ${Math.max(w, h)}x${Math.min(w, h)}`;
  };
  const sizes = new Map<string, number>();
  for (const e of closed) sizes.set(size(e), (sizes.get(size(e)) ?? 0) + 1);
  return { res, saved, cut, closed: closed.length, sizes, engraved: saved.entities.filter((e) => e.layer.toUpperCase() !== 'CUT') };
}

const none = new Set<string>();

describe('LASERCLEAN after 2D Nesting: the sheets only, never every part twice', () => {
  it('full sheet: the file holds exactly the packed parts with their holes; engraving stays with its part', () => {
    const { doc, a, hole, engrave, b } = partsDoc();
    const nested = nestParts2D(doc, [a.id, hole.id, engrave.id, b.id], { ...UI, sheetWidth: 600, sheetHeight: 400, quantities: { [a.id]: 3, [b.id]: 2 } } as NestOptions);
    expect(nested.placedCount).toBe(5);
    const f = laserFile(nested.doc, laserDrawingScope(nested.doc, none));
    // 3 brackets with a hole each + 2 plates = 8 closed cuts; no original, no 600 × 400 sheet frame.
    expect(f.closed).toBe(8);
    expect(Object.fromEntries(f.sizes)).toEqual({ 'rect 100x60': 3, 'circle r10': 3, 'rect 50x40': 2 });
    expect(f.res.openContours).toBe(0);
    // The engraved line goes with each packed bracket, never on the cut layer.
    expect(f.engraved.filter((e) => e.type === 'line')).toHaveLength(3);
    const scope = laserNestScope(nested.doc);
    expect(scope).toMatchObject({ leftOut: { originals: 4, sheets: 1, remnant: 0 } });
    expect(scope?.info.packedParts).toBe(5);
  });

  it('remnant: the parts on the remnant are cut, the remnant edge is not', () => {
    const doc = createBlankDocument('mm');
    const remnant = rect(doc, 0, 0, 300, 200);
    const part = rect(doc, 500, 0, 60, 40);
    doc.entities.push(remnant, part);
    const r = resolveNestRemnant(doc, remnant.id);
    if (!r.ok) throw new Error('remnant');
    const nested = nestParts2D(doc, [part.id], { sheetWidth: 0, sheetHeight: 0, spacing: 4, quantities: { [part.id]: 5 }, sheetContour: r.contour });
    expect(nested.placedCount).toBe(5);
    const f = laserFile(nested.doc, laserDrawingScope(nested.doc, none));
    expect(f.closed).toBe(5);
    expect(Object.fromEntries(f.sizes)).toEqual({ 'rect 60x40': 5 });
    expect(laserNestScope(nested.doc)?.leftOut).toMatchObject({ originals: 1, remnant: 1 });
  });

  it('several sheets: every packed part on every sheet, no frame', () => {
    const { doc, b } = partsDoc();
    const nested = nestParts2D(doc, [b.id], { ...UI, sheetWidth: 120, sheetHeight: 100, quantities: { [b.id]: 9 } } as NestOptions);
    expect(nested.sheetsUsed).toBeGreaterThan(1);
    const f = laserFile(nested.doc, laserDrawingScope(nested.doc, none));
    expect(Object.fromEntries(f.sizes)).toEqual({ 'rect 50x40': 9 });
    // A frame and its label are one sheet: the studio names sheets, not objects.
    expect(laserNestScope(nested.doc)?.leftOut.sheets).toBe(nested.sheetsUsed);
  });

  it('Whole drawing stays a choice: it cleans everything, originals included', () => {
    const { doc, a, hole, engrave, b } = partsDoc();
    const nested = nestParts2D(doc, [a.id, hole.id, engrave.id, b.id], { ...UI, sheetWidth: 600, sheetHeight: 400, quantities: { [a.id]: 2 } } as NestOptions);
    expect(laserDrawingScope(nested.doc, none, false)).toBeNull();
    expect(laserFile(nested.doc, null).sizes.get('rect 100x60')).toBe(3);
  });

  it('no nest: a plain drawing and the drawing after Undo of Transfer are cleaned whole, as before', () => {
    const { doc } = partsDoc();
    expect(laserNestScope(doc)).toBeNull();
    expect(laserDrawingScope(doc, none)).toBeNull();
    expect(laserNestTagsMissing(doc)).toBe(false);
    expect(laserFile(doc, null).sizes.get('rect 100x60')).toBe(1);
  });

  it('Apply to Drawing never removes or changes an original, a sheet frame or the remnant', () => {
    const { doc, a, hole, engrave, b } = partsDoc();
    const nested = nestParts2D(doc, [a.id, hole.id, engrave.id, b.id], { ...UI, sheetWidth: 600, sheetHeight: 400, quantities: { [a.id]: 2, [b.id]: 2 } } as NestOptions);
    const scope = laserDrawingScope(nested.doc, none);
    const res = cleanDocumentForLaser(nested.doc, getDefaultLaserProfile(), { scopeIds: new Set(scope) });
    const after = applyLaserCleanupToDocument(nested.doc, res, planLaserCleanupApply(res).childIds);
    const untouched = nested.doc.entities.filter((e) => e.nestCopy?.role !== 'part');
    for (const e of untouched) expect(after.entities.find((x) => x.id === e.id), e.id).toEqual(e);
  });

  it('a selection is used as picked, and the parts picked twice are counted', () => {
    const { doc, a, hole, engrave, b } = partsDoc();
    const nested = nestParts2D(doc, [a.id, hole.id, engrave.id, b.id], { ...UI, sheetWidth: 600, sheetHeight: 400, quantities: { [a.id]: 2, [b.id]: 1 } } as NestOptions);
    const all = new Set(nested.doc.entities.map((e) => e.id));
    expect(laserDrawingScope(nested.doc, all)).toHaveLength(all.size);
    expect(laserNestSelectionDoubles(nested.doc, all)).toEqual({ doubled: 3, stock: 0 });
    const copies = new Set(nested.doc.entities.filter((e) => e.nestCopy?.role === 'part').map((e) => e.id));
    expect(laserNestSelectionDoubles(nested.doc, copies)).toEqual({ doubled: 0, stock: 0 });
  });

  it('saved and reopened: .f2d and tagged DXF keep the sheets only; a DXF without the tags is reported, not guessed', () => {
    const { doc, a, hole, engrave, b } = partsDoc();
    const nested = nestParts2D(doc, [a.id, hole.id, engrave.id, b.id], { ...UI, sheetWidth: 600, sheetHeight: 400, quantities: { [a.id]: 3, [b.id]: 2 } } as NestOptions);
    const f2d = deserializeProject(serializeProject(nested.doc));
    expect(laserFile(f2d, laserDrawingScope(f2d, none)).closed).toBe(8);
    const tagged = parseDxf(writeDxf(nested.doc), 'nest.dxf');
    expect(laserNestScope(tagged)?.info.packedParts).toBe(5);
    expect(laserFile(tagged, laserDrawingScope(tagged, none)).closed).toBe(8);
    const legacy = { ...nested.doc, entities: nested.doc.entities.map(e => ({ ...e, nestCopy: undefined })) };
    const dxf = parseDxf(writeDxf(legacy), 'nest.dxf');
    expect(laserNestScope(dxf)).toBeNull();
    expect(laserNestTagsMissing(dxf)).toBe(true);
    expect(laserDrawingScope(dxf, none)).toBeNull();
  });
});
