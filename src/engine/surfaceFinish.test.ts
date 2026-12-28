import { searchSymbolLibrary } from '@core/v4SymbolLibrary';
import { describe, expect, it } from 'vitest';
import { makeBaseProps, createBlankDocument, resolveInsertEntities, type InsertEntity } from '@core/index';
import { insertLibrarySymbol, STANDARD_SYMBOL_LIBRARY } from '@core/symbolLibrary';
import { computeCommandPreview, applyPlaceBlockFieldValues, createPlaceBlockCommandState, handleCommandPoint, PLACEBLOCK_FIELD_VALUES } from './commandRunner';

const block = STANDARD_SYMBOL_LIBRARY.find(s => s.id === 'SURFACE-FINISH')!.block;
const start = () => ({ ...createPlaceBlockCommandState(block.name, 1, 1, 0, block), fromSymbolLibrary: true });

describe('Surface texture notes', () => {
  it('finds all three finishes and the existing fillet weld in all UI languages', () => {
    for (const word of 'Ra Rz roughness ruhed overflade Rauheit rugosidad rugosité rugosità ruwheid ruhet chropowatość rugosidade ytjämnhet pürüzlülük 粗糙度'.split(' ')) {
      expect(searchSymbolLibrary(word).filter(s => s.id.startsWith('SURFACE-FINISH')), word).toHaveLength(3);
    }
    for (const word of 'weld svejs Schweiß soldadura soudure saldatura lassen sveis spawanie solda svets kaynak 焊接'.split(' ')) {
      expect(searchSymbolLibrary(word).map(s => s.id), word).toContain('WELD-FILLET');
    }
  });
  it.each(['mm', 'cm', 'm', 'in'] as const)('uses the active dimension text height and scale in %s', units => {
    const doc = createBlankDocument('shaft', units);
    doc.dimStyle.scale = 5;
    const { doc: after } = insertLibrarySymbol(doc, block.name, { x: 40, y: 1 })!;
    const stamp = after.entities[0] as InsertEntity;
    const parts = resolveInsertEntities({ ...stamp, attributes: { ROUGHNESS: 'Rz 4' } }, after);
    expect(parts.find(e => e.type === 'text')?.height).toBeCloseTo(doc.dimStyle.textHeight * 5);
  });
  it('projects the ghost and stamp onto a slope and keeps the lower edge readable after flipping', () => {
    const doc = createBlankDocument('shaft', 'mm');
    doc.entities.push({ ...makeBaseProps(doc), type: 'polyline', closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 30 }, { x: 0, y: 130 }] });
    for (const [x, y, px, py, angle] of [[51, 81, 50, 80, -45], [50, 1, 50, 0, 180], [99, 12, 100, 12, -90]]) {
      const cursor = { x, y };
      const ghost = computeCommandPreview(start(), cursor, doc, 5).entities[0] as InsertEntity;
      const result = handleCommandPoint(start(), cursor, doc, 2);
      if (angle === -45) expect(result.logs?.[0]).toContain('rot -45°');
      const after = result.docPatch!(doc);
      const stamp = after.entities[1] as InsertEntity;
      expect(ghost.position).toEqual(stamp.position);
      expect(ghost.rotation).toBe(stamp.rotation);
      expect(stamp.position.x).toBeCloseTo(px);
      expect(stamp.position.y).toBeCloseTo(py);
      expect(Math.cos(stamp.rotation - angle * Math.PI / 180)).toBeCloseTo(1);
      for (const scaleX of [1, -1]) {
        const parts = resolveInsertEntities({ ...stamp, scaleX, attributes: { ROUGHNESS: 'N6' } }, after);
        const t = parts.find(e => e.type === 'text')!;
        expect(t.text).toBe('N6');
        expect(Math.cos(t.rotation)).toBeGreaterThan(-1e-8);
        if (angle === -90) expect(Math.sin(t.rotation)).toBeCloseTo(1);
      }
    }
  });
  it('uses the radial normal on arcs, cursor side on lines and leaves free points alone', () => {
    const doc = createBlankDocument('shaft', 'mm');
    doc.entities.push({ ...makeBaseProps(doc), type: 'arc', center: { x: 0, y: 0 }, radius: 10, startAngle: 0, endAngle: Math.PI },
      { ...makeBaseProps(doc), type: 'line', p1: { x: 30, y: -50 }, p2: { x: 30, y: 50 } });
    const preview = (x: number, y: number) => computeCommandPreview(start(), { x, y }, doc, 5).entities[0] as InsertEntity;
    expect(preview(6.6, 8.8).position.x).toBeCloseTo(6);
    expect(Math.sin(preview(6.6, 8.8).rotation)).toBeCloseTo(-0.6);
    expect(Math.sin(preview(29, 0).rotation)).toBeCloseTo(1);
    expect(Math.sin(preview(31, 0).rotation)).toBeCloseTo(-1);
    expect(preview(37, 5).position).toEqual({ x: 37, y: 5 });
  });
  it('distinguishes the open legs, removal bar and no-removal circle', () => {
    const variants = STANDARD_SYMBOL_LIBRARY.filter(s => s.id.startsWith('SURFACE-FINISH'));
    expect(variants.map(s => s.id)).toEqual(['SURFACE-FINISH-ANY', 'SURFACE-FINISH', 'SURFACE-FINISH-KEEP']);
    expect(variants.map(s => s.block.entities.map(e => e.type))).toEqual([
      ['polyline'], ['polyline', 'line'], ['polyline', 'circle'],
    ]);
    for (const s of variants) expect(s.block.attDefs?.map(a => a.tag)).toEqual(['ROUGHNESS', 'PROCESS']);
  });
  it('asks at the first stamp, renders only filled fields and respects DIMDSEP without changing the source', () => {
    const doc = createBlankDocument('shaft', 'mm');
    doc.dimStyle.decimalSeparator = ',';
    const result = handleCommandPoint(start(), { x: 0, y: 0 }, doc, 1);
    expect(result.nextState?.mode).toBe(PLACEBLOCK_FIELD_VALUES);
    const placed = result.docPatch!(doc);
    const texts = (d: typeof doc) => resolveInsertEntities(d.entities[0] as InsertEntity, d)
      .flatMap(e => e.type === 'text' ? [e.text] : []);
    expect(texts(placed)).toEqual([]);
    const edit = applyPlaceBlockFieldValues(result.nextState!, { ROUGHNESS: 'Ra 1.6', PROCESS: 'Grind' }, false);
    const after = edit.docPatch!(placed);
    expect(texts(after)).toEqual(['Ra 1,6', 'Grind']);
    expect((after.entities[0] as InsertEntity).attributes?.ROUGHNESS).toBe('Ra 1.6');
    const next = handleCommandPoint(edit.nextState!, { x: 50, y: 0 }, after, 1);
    expect((next.docPatch!(after).entities[1] as InsertEntity).attributes?.ROUGHNESS).toBe('Ra 1.6');
  });
});
