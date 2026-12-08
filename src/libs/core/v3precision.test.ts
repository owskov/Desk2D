import { describe, expect, it } from 'vitest';
import type { Point2D } from '@geom/index';
import {
  addDimensionBreak,
  alignMultileaders,
  applyTextStyleToDoc,
  createJoggedRadiusDim,
  createQuickDimensions,
  createToleranceEntity,
  GDT_SYMBOL_CHAR,
  getAnnotativeScaleFactor,
  setDimensionInspection,
  spaceDimensionsEvenly,
  spellCheckDocument,
  upsertDimStyle,
} from './annotationOps';
import { makeBaseProps } from './entityOps';
import {
  applyIsometricConstraint,
  filterLayersByQuery,
  fromOffsetPoint,
  getEntitiesAtPointOrdered,
  layerDeleteForce,
  layerFreezeByEntity,
  layerMakeCurrent,
  layerMerge,
  layerThawAll,
  midBetween2Points,
  resolveExtendedSnap,
  restoreLayerState,
  saveLayerState,
  selectEntitiesByFence,
  selectEntitiesByLasso,
  selectEntitiesByPolygon,
  selectSimilarEntities,
} from './precisionOps';
import { createBlankDocument } from './types';
import type { CadDocument, CadEntity, DimensionEntity, LeaderEntity, LineEntity, TextEntity } from './types';

const pt = (x: number, y: number): Point2D => ({ x, y });

function line(doc: CadDocument, id: string, p1: Point2D, p2: Point2D, overrides: Partial<LineEntity> = {}): LineEntity {
  return { ...makeBaseProps(doc), id, type: 'line', p1, p2, ...overrides };
}

function textEntity(doc: CadDocument, text: string, position = pt(0, 0)): TextEntity {
  return { ...makeBaseProps(doc), type: 'text', position, text, height: 3, rotation: 0, align: 'left' };
}

function horizontalDimension(doc: CadDocument, y: number): DimensionEntity {
  return { ...makeBaseProps(doc), type: 'dimension', dimType: 'linear', linearDir: 'horizontal', p1: pt(0, 0), p2: pt(10, 0), textPos: pt(5, y) };
}

describe('Extended object snaps', () => {
  it('computes M2P and FROM coordinates', () => {
    expect(midBetween2Points(pt(-4, 6), pt(8, -10))).toEqual(pt(2, -2));
    expect(fromOffsetPoint(pt(-4, 6), 3, -8)).toEqual(pt(-1, -2));
  });

  it('projects beyond either endpoint and respects visibility and the snap aperture', () => {
    const doc = createBlankDocument();
    doc.settings.osnapModes.extension = true;
    const segment = line(doc, 'edge', pt(0, 0), pt(10, 0), { layer: 'CENTER' });
    doc.entities = [segment, line(doc, 'degenerate', pt(4, 3), pt(4, 3))];

    expect(resolveExtendedSnap(pt(15, 0.4), doc, 10)).toMatchObject({
      kind: 'extension', point: pt(15, 0), guides: [{ origin: segment.p2, angleRad: 0 }],
    });
    expect(resolveExtendedSnap(pt(-5, -0.4), doc, 10)).toMatchObject({ kind: 'extension', point: pt(-5, 0) });
    expect(resolveExtendedSnap(pt(5, 0.4), doc, 10)).toBeNull();
    expect(resolveExtendedSnap(pt(15, 1.5), doc, 10)).toBeNull();
    expect(resolveExtendedSnap(pt(15, 0.4), layerFreezeByEntity(doc, 'CENTER'), 10)).toBeNull();
  });

  it('projects through the base point parallel to the hovered line', () => {
    const doc = createBlankDocument();
    doc.settings.osnapModes.parallel = true;
    const hovered = line(doc, 'edge', pt(0, 0), pt(10, 0));
    expect(resolveExtendedSnap(pt(-4, 5.5), doc, 10, pt(1, 5), hovered)).toMatchObject({
      kind: 'parallel', point: pt(-4, 5), guides: [{ origin: pt(1, 5), angleRad: Math.PI }],
    });
    expect(resolveExtendedSnap(pt(-4, 5.5), doc, 10, null, hovered)).toBeNull();
    expect(resolveExtendedSnap(pt(1, 5.5), doc, 10, pt(1, 5), hovered)).toBeNull();
  });

  it('keeps the extended snap aperture in pixels at very low model zoom', () => {
    const doc = createBlankDocument();
    const zoom = 5e-7;
    const offset = 5 / zoom;
    const segment = line(doc, 'edge', pt(0, 0), pt(1.5e9, 0));
    doc.entities = [segment, textEntity(doc, 'Anchor', pt(0, 1e9))];
    doc.settings.osnapModes.extension = true;
    doc.settings.osnapModes.insertion = true;
    doc.settings.osnapModes.parallel = true;

    expect(resolveExtendedSnap(pt(1.6e9, offset), doc, zoom)).toMatchObject({
      kind: 'extension', point: pt(1.6e9, 0),
    });
    expect(resolveExtendedSnap(pt(0, 1e9 + offset), doc, zoom)).toMatchObject({
      kind: 'insertion', point: pt(0, 1e9),
    });
    expect(resolveExtendedSnap(pt(1.6e9, 1e9 + offset), doc, zoom, pt(1.5e9, 1e9), segment)).toMatchObject({
      kind: 'parallel', point: pt(1.6e9, 1e9),
    });
    expect(resolveExtendedSnap(pt(1.6e9, 15 / zoom), doc, zoom)).toBeNull();
  });

  it('targets all six insertion entity types and respects the master snap mode', () => {
    const doc = createBlankDocument();
    doc.settings.osnapModes.insertion = true;
    const base = makeBaseProps(doc);
    doc.entities = [
      textEntity(doc, 'Wall', pt(1, 0)),
      { ...base, id: 'mtext', type: 'mtext', position: pt(5, 0), text: '', height: 3, width: 10, rotation: 0, lineSpacing: 1 },
      { ...base, id: 'insert', type: 'insert', position: pt(9, 0), blockName: 'Block', scaleX: 1, scaleY: 1, rotation: 0 },
      { ...base, id: 'table', type: 'table', position: pt(13, 0), rows: 1, cols: 1, rowHeights: [5], colWidths: [20], cells: [['']], textHeight: 3 },
      { ...base, id: 'xref', type: 'xref', position: pt(17, 0), name: 'Site', fileName: 'site.dxf', scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, loaded: true, entities: [] },
      createToleranceEntity(doc, { position: pt(21, 0), height: 3, symbol: 'position', diameterSymbol: true, toleranceValue: '0.05', materialCondition: 'M' }),
    ];
    for (const x of [1, 5, 9, 13, 17, 21]) {
      expect(resolveExtendedSnap(pt(x + 0.1, 0.1), doc, 20)).toEqual({ kind: 'insertion', point: pt(x, 0), label: 'Insertion', guides: [] });
    }
    doc.settings.osnapEnabled = false;
    expect(resolveExtendedSnap(pt(1, 0), doc, 20)).toBeNull();
  });

  it('projects onto the nearest active isometric axis in either direction', () => {
    expect(applyIsometricConstraint(pt(2, 3), pt(3, 13), 'left')).toEqual(pt(2, 13));
    expect(applyIsometricConstraint(pt(2, 3), pt(3, -7), 'right')).toEqual(pt(2, -7));
    const top = applyIsometricConstraint(pt(0, 0), pt(-10, 5), 'top');
    expect(top.y).toBeCloseTo(-top.x / Math.sqrt(3));
    const right = applyIsometricConstraint(pt(0, 0), pt(-10, -5), 'right');
    expect(right.y).toBeCloseTo(right.x / Math.sqrt(3));
  });
});

describe('Advanced selection', () => {
  it('distinguishes window from crossing selection for lasso and polygon', () => {
    const doc = createBlankDocument();
    doc.entities = [
      line(doc, 'inside', pt(2, 2), pt(8, 2)),
      line(doc, 'crosses', pt(-1, 5), pt(11, 5)),
      line(doc, 'hidden', pt(2, 3), pt(8, 3), { visible: false }),
      line(doc, 'outside', pt(12, 2), pt(15, 5)),
      { ...makeBaseProps(doc), id: 'curve', type: 'circle', center: pt(10, 6), radius: 2 },
      { ...makeBaseProps(doc), id: 'surrounds', type: 'circle', center: pt(5, 5), radius: 20 },
      { ...makeBaseProps(doc), id: 'infinite', type: 'xline', origin: pt(20, 5), dir: pt(1, 0) },
    ];
    const selection = [pt(0, 0), pt(10, 0), pt(10, 10), pt(0, 10)];
    for (const select of [selectEntitiesByLasso, selectEntitiesByPolygon]) {
      expect(select(doc, selection, false)).toEqual(new Set(['inside']));
      expect(select(doc, selection, true)).toEqual(new Set(['inside', 'crosses', 'curve', 'infinite']));
    }

    const concave = [pt(0, 0), pt(10, 0), pt(10, 10), pt(7, 10), pt(7, 4), pt(3, 4), pt(3, 10), pt(0, 10)];
    doc.entities = [line(doc, 'bridges notch', pt(2, 8), pt(8, 8)), line(doc, 'boundary', pt(3, 4), pt(7, 4))];
    expect(selectEntitiesByPolygon(doc, concave, false)).toEqual(new Set(['boundary']));
    expect(selectEntitiesByPolygon(doc, concave, true)).toEqual(new Set(['bridges notch', 'boundary']));
  });

  it('picks fence intersections and overlaps without closing the fence', () => {
    const doc = createBlankDocument();
    doc.entities = [
      line(doc, 'hit', pt(2, -1), pt(2, 3)),
      line(doc, 'collinear', pt(3, 0), pt(4, 0)),
      line(doc, 'would hit closing edge', pt(2, 2), pt(3, 2)),
      { ...makeBaseProps(doc), id: 'circle', type: 'circle', center: pt(7, 3), radius: 1 },
      { ...makeBaseProps(doc), id: 'point', type: 'point', position: pt(6, 2) },
    ];
    expect(selectEntitiesByFence(doc, [pt(0, 0), pt(6, 0), pt(6, 6)])).toEqual(new Set(['hit', 'collinear', 'circle', 'point']));
    expect(selectEntitiesByFence(doc, [pt(0, 0)])).toEqual(new Set());
  });

  it('matches each seed by entity type and optional property criteria', () => {
    const doc = createBlankDocument();
    const p1 = pt(0, 0);
    const p2 = pt(10, 0);
    doc.entities = [
      line(doc, 'seed', p1, p2, { layer: 'CENTER', color: '#AABBCC', linetype: 'DASHED' }),
      line(doc, 'same layer', p1, p2, { layer: 'CENTER', color: '#AABBCC' }),
      line(doc, 'same properties', p1, p2, { layer: 'TEXT', color: '#aabbcc', linetype: 'DASHED' }),
      line(doc, 'another layer', p1, p2, { layer: 'HATCH' }),
      { ...makeBaseProps(doc), type: 'point', position: p1, layer: 'CENTER', id: 'different type' },
    ];
    expect(selectSimilarEntities(doc, new Set(['seed']))).toEqual(new Set(['seed', 'same layer']));
    expect(selectSimilarEntities(doc, new Set(['seed']), { matchColor: true, matchLinetype: true })).toEqual(new Set(['seed', 'same properties']));
    expect(selectSimilarEntities(doc, new Set(['seed', 'another layer']))).toEqual(new Set(['seed', 'same layer', 'another layer']));
  });

  it('cycles overlapping entities in ascending distance with stable ties', () => {
    const doc = createBlankDocument();
    doc.entities = [
      line(doc, 'far enough', pt(0, 1), pt(10, 1)),
      line(doc, 'first direct hit', pt(0, 0), pt(10, 0)),
      line(doc, 'second direct hit', pt(5, -5), pt(5, 5)),
      line(doc, 'invisible', pt(0, 0), pt(10, 0), { visible: false }),
      line(doc, 'outside tolerance', pt(0, 3), pt(10, 3)),
    ];
    expect(getEntitiesAtPointOrdered(doc, pt(5, 0), 1).map(({ id }) => id)).toEqual(['first direct hit', 'second direct hit', 'far enough']);
  });
});

describe('Layer state and commands', () => {
  it('restores saved layer properties by name or ID and preserves new layers', () => {
    const original = createBlankDocument();
    const saved = saveLayerState(original, 'Drafting');
    const state = saved.layerStates![0];
    const dark = layerFreezeByEntity(saved, 'CENTER');
    const changed = { ...dark, layers: [...dark.layers.map((layer) => layer.name === 'CENTER' ? { ...layer, color: '#000000', locked: true } : layer), { ...dark.layers[0], name: 'NEW' }] };
    expect(state.layers).toEqual(original.layers);
    expect(state.layers[0]).not.toBe(original.layers[0]);
    expect(restoreLayerState(changed, 'drafting').layers).toEqual([...original.layers, changed.layers.at(-1)]);
    expect(restoreLayerState(changed, state.id).layers.find(({ name }) => name === 'CENTER')).toEqual(original.layers.find(({ name }) => name === 'CENTER'));
    expect(saveLayerState(changed, 'DRAFTING').layerStates).toHaveLength(1);
  });

  it('freezes, thaws and makes layers current with case-insensitive lookup', () => {
    const doc = createBlankDocument();
    const frozen = layerFreezeByEntity(doc, 'center');
    expect(frozen.layers.find(({ name }) => name === 'CENTER')?.frozen).toBe(true);
    expect(layerFreezeByEntity(frozen, '0')).toBe(frozen);
    expect(layerMakeCurrent(frozen, 'center').currentLayer).toBe('CENTER');
    expect(layerMakeCurrent(frozen, 'center').layers.find(({ name }) => name === 'CENTER')?.frozen).toBe(false);
    expect(layerThawAll(frozen).layers).toEqual(doc.layers);
  });

  it('merges and deletes layers and their entities across model, blocks, and paper space', () => {
    const doc = layerMakeCurrent(createBlankDocument(), 'CENTER');
    doc.entities = [line(doc, 'model', pt(0, 0), pt(2, 0))];
    doc.blocks.Test = { name: 'Test', basePoint: pt(0, 0), entities: [line(doc, 'block', pt(0, 0), pt(2, 0))] };
    doc.layouts[0].paperEntities = [line(doc, 'paper', pt(0, 0), pt(2, 0))];
    const merged = layerMerge(doc, 'center', 'text');
    expect(merged.currentLayer).toBe('TEXT');
    expect(merged.layers.some(({ name }) => name === 'CENTER')).toBe(false);
    expect([merged.entities[0], merged.blocks.Test.entities[0], merged.layouts[0].paperEntities![0]].map(({ layer }) => layer)).toEqual(['TEXT', 'TEXT', 'TEXT']);
    expect(layerMerge(doc, '0', 'TEXT')).toBe(doc);
    expect(layerDeleteForce(merged, '0')).toBe(merged);
    const deleted = layerDeleteForce(merged, 'text');
    expect(deleted.currentLayer).toBe('0');
    expect(deleted.layers.some(({ name }) => name === 'TEXT')).toBe(false);
    expect([deleted.entities, deleted.blocks.Test.entities, deleted.layouts[0].paperEntities]).toEqual([[], [], []]);
    expect(doc.entities[0].layer).toBe('CENTER');
  });

  it('filters names and descriptions with used, visible, locked, and frozen flags', () => {
    const doc = layerFreezeByEntity(createBlankDocument(), 'CENTER');
    doc.layers = doc.layers.map((layer) => layer.name === 'TEXT' ? { ...layer, locked: true } : layer);
    doc.entities = [line(doc, 'entity', pt(0, 0), pt(1, 1), { layer: 'text' })];
    expect(filterLayersByQuery(doc.layers, ' callouts ', 'used', doc).map(({ name }) => name)).toEqual(['TEXT']);
    expect(filterLayersByQuery(doc.layers, '', 'frozen').map(({ name }) => name)).toEqual(['CENTER']);
    expect(filterLayersByQuery(doc.layers, '', 'locked').map(({ name }) => name)).toEqual(['TEXT']);
    expect(filterLayersByQuery(doc.layers, 'center', 'visible')).toEqual([]);
  });
});

describe('Dimensions and annotation', () => {
  it('creates a jogged radius dimension with the radius and jog geometry', () => {
    const doc = layerMakeCurrent(createBlankDocument(), 'DIMENSIONS');
    const center = pt(0, 0);
    const dim = createJoggedRadiusDim(doc, center, pt(20, 0), pt(10, 2), pt(18, 5));
    expect(dim).toMatchObject({ type: 'dimension', dimType: 'jogged', layer: 'DIMENSIONS', p1: pt(0, 0), p2: pt(20, 0), jogPoint: pt(10, 2), textPos: pt(18, 5), styleName: doc.dimStyle.name });
    expect(dim.p1).not.toBe(center);
  });

  it('spaces parallel dimensions from the first selected dimension and moves their break markers', () => {
    const doc = createBlankDocument();
    const base = horizontalDimension(doc, 12);
    const inner = horizontalDimension(doc, 10);
    const outer = horizontalDimension(doc, 28);
    outer.breaks = [pt(8, 28)];
    const vertical: DimensionEntity = { ...horizontalDimension(doc, 5), linearDir: 'vertical', p2: pt(0, 10), textPos: pt(4, 5) };
    doc.entities = [outer, base, inner, vertical];
    const result = spaceDimensionsEvenly(doc, [base.id, outer.id, inner.id, vertical.id], 5);
    expect(result.entities).toEqual([
      { ...outer, textPos: pt(5, 17), breaks: [pt(8, 17)] }, base, { ...inner, textPos: pt(5, 7) }, vertical,
    ]);
    expect(doc.entities[0]).toBe(outer);
  });

  it('preserves the measured axis of an auto-oriented dimension when it moves', () => {
    const doc = createBlankDocument();
    const base = horizontalDimension(doc, 0);
    const auto: DimensionEntity = { ...horizontalDimension(doc, 20), p2: pt(10, 10), textPos: pt(8, 20), linearDir: 'auto' };
    doc.entities = [base, auto];
    const spaced = spaceDimensionsEvenly(doc, [base.id, auto.id], 5);
    expect(spaced.entities[1]).toMatchObject({ linearDir: 'horizontal', textPos: pt(8, 5) });
  });

  it('adds dimension breaks once and supports setting and clearing inspection fields', () => {
    const doc = createBlankDocument();
    const dim = horizontalDimension(doc, 10);
    doc.entities = [dim];
    const withBreak = addDimensionBreak(doc, dim.id, pt(6, 10));
    expect(withBreak.entities[0]).toMatchObject({ breaks: [pt(6, 10)] });
    expect(addDimensionBreak(withBreak, dim.id, pt(6, 10))).toBe(withBreak);
    expect(addDimensionBreak(doc, 'missing', pt(6, 10))).toBe(doc);
    const inspection = { shape: 'round' as const, label: 'Check', rate: '100%' };
    const inspected = setDimensionInspection(withBreak, dim.id, inspection);
    expect(inspected.entities[0]).toMatchObject({ inspection, breaks: [pt(6, 10)] });
    expect((setDimensionInspection(inspected, dim.id, undefined).entities[0] as DimensionEntity).inspection).toBeUndefined();
  });

  it('chains QDIM through sorted distinct vertices and centers on a common dimension line', () => {
    const doc = createBlankDocument();
    doc.entities = [
      line(doc, 'line', pt(10, 6), pt(0, 0)),
      { ...makeBaseProps(doc), type: 'polyline', id: 'polyline', vertices: [pt(10, 4), pt(15, 8)], closed: false },
      { ...makeBaseProps(doc), type: 'circle', id: 'circle', center: pt(20, 3), radius: 1 },
      { ...makeBaseProps(doc), type: 'point', id: 'unselected', position: pt(25, 20) },
    ];
    const ids = ['circle', 'line', 'polyline'];
    const dims = createQuickDimensions(doc, ids, 5, 'horizontal');
    expect(dims.map(({ p1, p2 }) => [p1, p2])).toEqual([[pt(0, 0), pt(10, 6)], [pt(10, 6), pt(15, 8)], [pt(15, 8), pt(20, 3)]]);
    expect(dims.map(({ textPos, linearDir }) => [textPos.y, linearDir])).toEqual([[13, 'horizontal'], [13, 'horizontal'], [13, 'horizontal']]);
    const vertical = createQuickDimensions(doc, ids, -5, 'vertical');
    expect(vertical.map(({ p1, p2, textPos }) => [p1.y, p2.y, textPos.x])).toEqual([[0, 3, -5], [3, 4, -5], [4, 6, -5], [6, 8, -5]]);
  });

  it('creates a GD&T entity and exposes all symbol characters', () => {
    const doc = layerMakeCurrent(createBlankDocument(), 'DIMENSIONS');
    const opts = { position: pt(2, 3), height: 5, symbol: 'position', diameterSymbol: true, toleranceValue: '0.05', materialCondition: 'M', datum1: 'A', datum2: 'B' } as const;
    const entity = createToleranceEntity(doc, opts);
    expect(entity).toMatchObject({ ...opts, type: 'tolerance', layer: 'DIMENSIONS', color: 'BYLAYER', lineweight: -1 });
    expect(entity.id).toBeTruthy();
    expect(Object.values(GDT_SYMBOL_CHAR).join('')).toBe('⌖⊥∥◎⏥⏤○⌭⌒⌓∠↗⌰⌯');
  });

  it('upserts text and dimension styles with optional activation and supports annotative scale', () => {
    const doc = createBlankDocument();
    const style = { ...doc.textStyles![0], name: 'Notes', fontFamily: 'mono' as const };
    const updated = applyTextStyleToDoc(doc, style, true);
    expect(updated.currentTextStyle).toBe('Notes');
    const edited = applyTextStyleToDoc(updated, { ...style, name: 'notes', height: 5 });
    expect(edited.textStyles?.filter(({ name }) => name.toLowerCase() === 'notes')).toEqual([{ ...style, height: 5 }]);
    const dimStyle = { ...doc.dimStyle, name: 'Annotated', precision: 4, annotative: true };
    const catalog = upsertDimStyle(doc, dimStyle);
    expect(catalog.dimStyle).toBe(doc.dimStyle);
    const current = upsertDimStyle(catalog, dimStyle, true);
    expect(current.dimStyle).toEqual(dimStyle);
    expect(upsertDimStyle(current, { ...dimStyle, precision: 5 }).dimStyle.precision).toBe(5);
    const scaledDoc = { ...catalog, settings: { ...catalog.settings, annotativeScale: 50 } };
    const dim = { ...horizontalDimension(doc, 10), styleName: dimStyle.name };
    expect(getAnnotativeScaleFactor(scaledDoc, dim)).toBe(50);
    expect(getAnnotativeScaleFactor(scaledDoc, { ...dim, annotative: false })).toBe(1);
    expect(getAnnotativeScaleFactor(scaledDoc, { ...textEntity(doc, 'Note'), annotative: true })).toBe(50);
  });

  it('aligns leader landing positions and keeps arrowheads attached', () => {
    const doc = createBlankDocument();
    const first: LeaderEntity = { ...makeBaseProps(doc), type: 'leader', points: [pt(2, 6), pt(8, 10), pt(11, 10)], extraLeaders: [[pt(3, 5), pt(8, 10), pt(11, 10)]], text: 'Note', textHeight: 3 };
    const second: LeaderEntity = { ...first, id: 'second', points: [pt(9, 3), pt(15, 6)] };
    const unrelated = textEntity(doc, 'Note');
    doc.entities = [first, second, unrelated];
    const result = alignMultileaders(doc, [first.id, second.id, unrelated.id], 25);
    expect(result.entities[0]).toMatchObject({ points: [pt(2, 6), pt(22, 10), pt(25, 10)], extraLeaders: [[pt(3, 5), pt(22, 10), pt(25, 10)]] });
    expect(result.entities[1]).toMatchObject({ points: [pt(9, 3), pt(25, 6)] });
    expect(result.entities[2]).toBe(unrelated);
  });

  it('flags WALLL, suggests WALL and recognizes CAD vocabulary and custom words', () => {
    const doc = createBlankDocument();
    const notes = textEntity(doc, 'FLANGE WITH CHAMFER\nWALLL TO BRACKET');
    const leader: CadEntity = { ...makeBaseProps(doc), type: 'leader', points: [pt(0, 0), pt(1, 1)], text: 'Mount Xylomark assembly', textHeight: 3 };
    const formatted = { ...notes, id: 'formatted', text: '\\FArial;CHECK WELD\\P%<\\AcVar Date>% SECTION A1' };
    doc.entities = [notes, leader, formatted];
    const issues = spellCheckDocument(doc, ['xylomark']);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ entityId: notes.id, word: 'WALLL', context: 'WALLL TO BRACKET', suggestions: expect.arrayContaining(['WALL']) });
    expect(issues[0].suggestions[0]).toBe('WALL');
  });
});
