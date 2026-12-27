import { beforeAll, describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  layerContent,
  layerDeleteForce,
  type CadDocument,
  type CadEntity,
  type Layer,
} from '@core/index';
import { commandHistoryLine, commandPrompt } from '@core/commandDisplay';
import { SUPPORTED_APP_LANGUAGES, loadAppLanguage, type AppLanguage } from '@core/i18n';
import { handleCommandInput, startCommand, type ActiveCommandState, type CommandActionResult } from './commandRunner';
import { runCadScript } from '../libs/scripting/scriptRunner';

// slet-lag-spoerg-01 (K1): deleting a layer with objects asks first, says how many and whether they are hidden or
// locked, and never shows hidden objects without saying so.

const OTHER_LANGS = SUPPORTED_APP_LANGUAGES.filter((l): l is Exclude<AppLanguage, 'en'> => l !== 'en');
beforeAll(async () => {
  await Promise.all(OTHER_LANGS.map((l) => loadAppLanguage(l)));
});

const layer = (name: string, patch: Partial<Layer> = {}): Layer => ({
  name, color: '#ffffff', linetype: 'CONTINUOUS', lineweight: 0.25, visible: true, frozen: false, locked: false, printable: true, ...patch,
});
const line = (id: string, layerName: string, y = 0): CadEntity =>
  ({ id, type: 'line', layer: layerName, p1: { x: 0, y }, p2: { x: 10, y } }) as CadEntity;

/** A drawing with an off layer OLD (one line in the model, one inside a block, one on a sheet) and a layer WALLS. */
function drawing(oldPatch: Partial<Layer> = { visible: false }): CadDocument {
  const blank = createBlankDocument();
  return {
    ...blank,
    layers: [...blank.layers, layer('OLD', oldPatch), layer('WALLS')],
    entities: [line('m1', 'OLD'), line('w1', 'WALLS', 20)],
    blocks: { TAG: { name: 'TAG', basePoint: { x: 0, y: 0 }, entities: [line('b1', 'OLD')] } } as CadDocument['blocks'],
    layouts: blank.layouts.map((l, i) => (i === 0 ? { ...l, paperEntities: [line('p1', 'OLD')] } : l)),
  };
}

const apply = (doc: CadDocument, res: CommandActionResult): CadDocument => (res.docPatch ? res.docPatch(doc) : doc);
const answer = (state: ActiveCommandState, input: string, doc: CadDocument) =>
  handleCommandInput(state, input, doc, null, 5, new Set());

describe('layerContent', () => {
  it('counts the model, sheets and blocks and reports off, frozen, locked and viewport freezes', () => {
    const doc = drawing({ visible: false, locked: true });
    const withVp = {
      ...doc,
      layouts: doc.layouts.map((l, i) => (i === 0 ? { ...l, viewports: [{ frozenLayers: ['old'] }] as unknown as typeof l.viewports } : l)),
    };
    expect(layerContent(withVp, 'OLD')).toEqual({
      model: 1, sheets: 1, blocks: 1, total: 3, off: true, frozen: false, locked: true, viewportsFrozen: 1,
    });
    expect(layerContent(doc, 'walls').total).toBe(1);
  });
});

describe('LAYDEL asks before it deletes a layer with objects', () => {
  it('says how many objects and that they are hidden, and changes nothing yet', () => {
    const doc = drawing();
    const res = startCommand('LAYDEL', doc, new Set(['m1']));
    expect(res.docPatch).toBeUndefined();
    expect(res.nextState?.mode).toBe('LAYDEL_CHOICE');
    expect(res.nextState?.prompt).toBe('LAYDEL: Delete layer "OLD" and its objects, or move the objects to another layer? [Delete/Move/Cancel] <Cancel>:');
    expect(res.logs).toEqual([
      'LAYDEL: Layer "OLD" has 3 objects (1 in the drawing, 1 on sheets, 1 inside blocks).',
      'LAYDEL: The layer is off, so its objects are hidden now.',
    ]);
  });

  it('Delete removes the layer and all its objects in one Undo step', () => {
    const doc = drawing();
    const start = startCommand('LAYDEL', doc, new Set(['m1']));
    const res = answer(start.nextState!, 'D', doc);
    expect(res.pushUndo).toBe(true);
    const next = apply(doc, res);
    expect(next.layers.some((l) => l.name === 'OLD')).toBe(false);
    expect(next.entities.map((e) => e.id)).toEqual(['w1']);
    expect(next.blocks.TAG.entities).toEqual([]);
    expect(next.layouts[0].paperEntities).toEqual([]);
    expect(res.logs).toEqual(['LAYDEL: Deleted layer "OLD" and its 3 objects. Ctrl+Z undoes this.']);
  });

  it('Move puts the objects on the chosen layer and says that hidden objects are visible now', () => {
    const doc = drawing();
    const start = startCommand('LAYDEL', doc, new Set(['m1']));
    const move = answer(start.nextState!, 'M', doc);
    expect(move.nextState?.mode).toBe('LAYDEL_TARGET');
    expect(move.nextState?.options?.[0].keyword).toBe('0');
    const res = answer(move.nextState!, 'WALLS', doc);
    const next = apply(doc, res);
    expect(next.layers.some((l) => l.name === 'OLD')).toBe(false);
    expect(next.entities.find((e) => e.id === 'm1')?.layer).toBe('WALLS');
    expect(next.blocks.TAG.entities[0].layer).toBe('WALLS');
    expect(res.logs).toEqual([
      'LAYDEL: Moved 3 objects to "WALLS" and deleted layer "OLD".',
      'LAYDEL: The objects were hidden. They are visible now on "WALLS".',
    ]);
  });

  it('Enter, Cancel and a command typed instead of an answer delete nothing', () => {
    const doc = drawing();
    const start = startCommand('LAYDEL', doc, new Set(['m1']));
    for (const input of ['', 'C', 'cancel']) {
      const res = answer(start.nextState!, input, doc);
      expect(res.docPatch, input).toBeUndefined();
      expect(res.nextState, input).toBeNull();
      expect(res.logs).toEqual(['LAYDEL: Nothing was deleted.']);
    }
    const next = answer(start.nextState!, 'LINE', doc);
    expect(next.docPatch).toBeUndefined();
    expect(next.nextState?.name).toBe('LINE');
    expect(next.logs?.[0]).toBe('LAYDEL: Nothing was deleted.');
  });

  it('a script that only says LAYDEL deletes nothing, and LAYDEL D deletes; the script never waits', () => {
    const doc = drawing();
    const keep = runCadScript('LAYDEL\nLINE 0,50 10,50\n\n', doc, undefined, undefined, ['m1']);
    expect(keep.error).toBeUndefined();
    expect(keep.doc.layers.some((l) => l.name === 'OLD')).toBe(true);
    expect(keep.doc.entities.length).toBe(3);
    const ended = runCadScript('LAYDEL\n', doc, undefined, undefined, ['m1']);
    expect(ended.doc.layers.some((l) => l.name === 'OLD')).toBe(true);
    const del = runCadScript('LAYDEL\nD\n', doc, undefined, undefined, ['m1']);
    expect(del.error).toBeUndefined();
    expect(del.doc.layers.some((l) => l.name === 'OLD')).toBe(false);
  });

  it('keeps layer 0 and the current layer rules as before', () => {
    const doc = { ...drawing(), currentLayer: 'OLD' };
    expect(startCommand('LAYDEL', { ...doc, entities: [line('z', '0')] }, new Set(['z'])).logs)
      .toEqual(['LAYDEL: Layer "0" cannot be deleted. Select an object on the layer you want to delete.']);
    const start = startCommand('LAYDEL', doc, new Set(['m1']));
    const next = apply(doc, answer(start.nextState!, 'D', doc));
    expect(next.currentLayer).toBe('0');
  });

  it('shows its prompt and lines in every UI language, with the buttons in that language', () => {
    const doc = drawing({ frozen: true, locked: true });
    const start = startCommand('LAYDEL', doc, new Set(['m1']));
    const state = start.nextState!;
    expect(commandPrompt(state, 'da')).toContain('Slet laget "OLD"');
    expect(commandPrompt(state, 'da')).toContain('Slet (D)');
    for (const lang of OTHER_LANGS) {
      expect(commandPrompt(state, lang), lang).not.toBe(state.prompt);
      for (const l of start.logs ?? []) expect(commandHistoryLine(l, lang), `${lang}: ${l}`).not.toBe(l);
      expect(commandHistoryLine('LAYDEL: Nothing was deleted.', lang), lang).not.toBe('LAYDEL: Nothing was deleted.');
    }
  });
});

describe('deleting a hidden layer never shows its content', () => {
  it('an attribute on an off layer stays hidden when the layer and its content are deleted', () => {
    const doc = drawing();
    const withAttr: CadDocument = {
      ...doc,
      entities: [...doc.entities, {
        id: 'i1', type: 'insert', layer: 'WALLS', blockName: 'TAG', position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0,
        attributeOverrides: { ROOM: { layer: 'OLD' } },
      } as unknown as CadEntity],
    };
    const next = layerDeleteForce(withAttr, 'OLD');
    const insert = next.entities.find((e) => e.id === 'i1') as Extract<CadEntity, { type: 'insert' }>;
    expect(insert.attributeOverrides?.ROOM).toMatchObject({ layer: '0', invisible: true });
  });
});
