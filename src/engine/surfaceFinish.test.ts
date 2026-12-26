import { describe, expect, it } from 'vitest';
import { createBlankDocument, resolveInsertEntities, type InsertEntity } from '@core/index';
import { STANDARD_SYMBOL_LIBRARY } from '@core/symbolLibrary';
import { applyPlaceBlockFieldValues, createPlaceBlockCommandState, handleCommandPoint, PLACEBLOCK_FIELD_VALUES } from './commandRunner';

const block = STANDARD_SYMBOL_LIBRARY.find(s => s.id === 'SURFACE-FINISH')!.block;
const start = () => ({ ...createPlaceBlockCommandState(block.name, 1, 1, 0, block), fromSymbolLibrary: true });

describe('Surface texture notes', () => {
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
