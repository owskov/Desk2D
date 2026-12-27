import { describe, expect, it } from 'vitest';
import { createBlankDocument, getAllBuiltInSymbols, resolveBlockAttributeTexts, searchSymbolLibrary, type CadDocument, type InsertEntity } from '@core/index';
import { connectBlockPinsWithWire, findDuplicateDesignators, fixComponentDesignators } from '@niche/index';
import { computeCommandPreview, createPlaceBlockCommandState, handleCommandPoint, switchPlaceBlockSymbol } from './commandRunner';
import { loadAppLanguage, SUPPORTED_APP_LANGUAGES, tUi } from '@core/i18n';
import { prepareSelectionCopy } from './copySelection';

const block = (name: string) => getAllBuiltInSymbols().find(s => s.id === 'ELEC-' + name)!.block;
const tags = (doc: CadDocument) => doc.entities.flatMap(e => e.type === 'insert' ? e.attributes?.TAG : []);
function stamp(doc: CadDocument, name: string, x: number, tag?: string) {
  const b = block(name);
  const state = createPlaceBlockCommandState(b.name, 1, 1, 0, b);
  return handleCommandPoint({ ...state, fromSymbolLibrary: true, relayTag: tag }, { x, y: 0 }, doc, 2).docPatch!(doc);
}
function copy(doc: CadDocument, ...indices: number[]) {
  const sources = indices.map(i => doc.entities[i]);
  return prepareSelectionCopy(doc, sources, { action: 'move', dx: 0, dy: 80, ids: new Set(sources.map(e => e.id)) }).apply(doc);
}

describe('electrical symbols', () => {
  it.each([
    ['PUSHBUTTON-NC', 'stop', '11 12'], ['CONTACT-NC', 'NF', '21 22'],
    ['RCD', 'HPFI', '1 2 N1 N2'], ['RCBO', 'RCBO', '1 2 N1 N2'],
    ['MAIN-SWITCH', 'isolator', '1 2'], ['SMOKE-ALARM', 'smoke', '1 2'],
    ['CONTACTOR', 'contactor', '1 2 3 4 5 6'], ['THERMAL-RELAY', 'overload', '1 2 3 4 5 6'],
    ['BREAKER-3P', '3P', '1 2 3 4 5 6'],
  ])('finds %s with wired terminals on layer 0', (name, query, pins) => {
    const item = searchSymbolLibrary(query, 'All').find(s => s.id === 'ELEC-' + name)!;
    expect(item?.category).toBe('Electrical');
    const { entities, connectionPins } = item.block;
    expect(connectionPins?.map(p => p.id)).toEqual(pins.split(' '));
    expect(new Set(entities.map(e => e.id)).size).toBe(entities.length);
    expect(entities.every(e => e.layer === '0' && e.color === 'BYBLOCK')).toBe(true);
    for (const p of connectionPins!) {
      const ends = entities.flatMap(e => e.type === 'line' ? [e.p1, e.p2] : []);
      expect(ends).toContainEqual(p.position);
    }
  });

  it.each(SUPPORTED_APP_LANGUAGES)('finds local names and keywords in %s', async lang => {
    await loadAppLanguage(lang);
    const items = getAllBuiltInSymbols().filter(s => s.id.startsWith('ELEC-') && tUi('symbolKeywords::' + s.id, lang, ''));
    expect(items).toHaveLength(9);
    for (const item of items) {
      expect(tUi('symbolDescription::' + item.id, lang, '')).toBeTruthy();
      for (const query of [tUi('symbol::' + item.name, lang), tUi('symbolKeywords::' + item.id, lang)]) {
        expect(searchSymbolLibrary(query, 'All', undefined, undefined, lang).map(s => s.id), query).toContain(item.id);
      }
    }
  });

  it.each([[90, 90], [135, -45], [180, 0], [270, 90], [-45, -45]])('keeps reference text readable at %i degrees', (angle, expected) => {
    const doc = createBlankDocument('panel', 'mm');
    const b = block('PUSHBUTTON-NC');
    const state = { ...createPlaceBlockCommandState(b.name, 1, 1, angle, b), fromSymbolLibrary: true };
    const cursor = { x: 10, y: 20 };
    const ghost = computeCommandPreview(state, cursor, doc).entities[0] as InsertEntity;
    const placed = handleCommandPoint(state, cursor, doc, 2).docPatch!(doc);
    const [tag] = resolveBlockAttributeTexts(placed.entities[0] as InsertEntity, b);
    const [preview] = resolveBlockAttributeTexts(ghost, b);
    expect(preview).toMatchObject({ rotation: tag.rotation, position: tag.position });
    expect(Math.cos(tag.rotation - expected * Math.PI / 180)).toBeCloseTo(1);
  });

  it('carries rotation but not a flip or scale across electrical tiles only', () => {
    const source = createPlaceBlockCommandState('ELEC-FUSE', -2, 2, 90, block('FUSE'));
    expect(switchPlaceBlockSymbol(source, 'ELEC-PUSHBUTTON', 1).numbers).toEqual([1, 1, 90]);
    expect(switchPlaceBlockSymbol(source, 'PLUMB-PUMP', 1).numbers).toEqual([1, 1, 0]);
  });

  it('numbers consecutive COPY operations from the same breaker separately', () => {
    const doc = stamp(createBlankDocument('panel', 'mm'), 'BREAKER-MCB', 0);
    expect(tags(copy(copy(doc, 0), 0))).toEqual(['Q1', 'Q2', 'Q3']);
    expect(tags(doc)).toEqual(['Q1']);
  });

  it('allows a shared coil and contact, preserving their relationship when copied as a set', () => {
    const coil = stamp(createBlankDocument('control', 'mm'), 'RELAY-COIL', 0);
    const pair = stamp(coil, 'CONTACT-NO', 80, 'K1');
    expect(tags(pair)).toEqual(['K1', 'K1']);
    expect(findDuplicateDesignators(pair)).toEqual([]);
    const twin = copy(pair, 1, 0);
    expect(tags(twin)).toEqual(['K1', 'K1', 'K2', 'K2']);
    const extra = stamp(twin, 'CONTACT-NC', 200, 'K1');
    expect(fixComponentDesignators(extra).changed).toBe(0);
    const duplicate = stamp(extra, 'RELAY-COIL', 300);
    (duplicate.entities.at(-1) as InsertEntity).attributes!.TAG = 'K1';
    expect(findDuplicateDesignators(duplicate)).toEqual(['K1']);
    expect(tags(fixComponentDesignators(duplicate).doc)).toEqual(['K1','K1','K2','K2','K1','K3']);
  });

  it('honors the reference picker even when a newer coil would supply a default', () => {
    const doc = stamp(stamp(createBlankDocument('control', 'mm'), 'RELAY-COIL', 0), 'RELAY-COIL', 80);
    expect(tags(stamp(doc, 'CONTACT-NO', 160))).toEqual(['K1', 'K2', 'K2']);
    expect(tags(stamp(doc, 'CONTACT-NO', 160, 'K1'))).toEqual(['K1', 'K2', 'K1']);
    expect(tags(stamp(doc, 'CONTACT-NO', 160, ''))).toEqual(['K1', 'K2', 'K3']);
    expect(tags(stamp(doc, 'CONTACT-NC', 160))).toEqual(['K1', 'K2', 'K3']);
  });

  it('matches new wire numbers to the 3.5 mm designators', () => {
    const doc = stamp(stamp(createBlankDocument('schematic', 'mm'), 'FUSE', 0), 'RELAY-COIL', 100);
    const wire = connectBlockPinsWithWire(doc, { insertId: doc.entities[0].id, pinId: '2' }, { insertId: doc.entities[1].id, pinId: 'A1' });
    expect(wire.doc.entities.find(e => e.id === wire.wireNet?.labelEntityId)).toMatchObject({ text: 'W001', height: 3.5 });
  });
});
