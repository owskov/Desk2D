import { describe, expect, it } from 'vitest';
import { createBlankDocument, type BlockDefinition, type CadDocument, type CadEntity } from '../core/index';
import {
  applySave,
  deleteEntry,
  entryFromDrawing,
  importStatusOf,
  insertConflicts,
  planBlockImport,
  blocksToFetch,
  legacyFolderEntry,
  MY_BLOCKS_STORAGE_KEY,
  myBlocksFileText,
  nestedBlocks,
  parseMyBlocksFile,
  planSave,
  prepareInsert,
  previewBlock,
  readMyBlocks,
  renameEntry,
  savableBlockNames,
  saveStatusOf,
  writeMyBlocks,
} from './myBlocks';

const line = (id: string, layer: string, x2: number): CadEntity =>
  ({ id, type: 'line', layer, color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, p1: { x: 0, y: 0 }, p2: { x: x2, y: 0 } }) as unknown as CadEntity;
const insert = (id: string, blockName: string): CadEntity =>
  ({ id, type: 'insert', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER', lineweight: -1, ltscale: 1, blockName, position: { x: 5, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 }) as unknown as CadEntity;

function drawing(units: CadDocument['settings']['units'], frameLength = 9): CadDocument {
  const doc = createBlankDocument('T');
  const leaf: BlockDefinition = { name: 'LEAF', basePoint: { x: 0, y: 0 }, entities: [line('l1', '0', 20)] };
  const knob: BlockDefinition = { name: 'KNOB', basePoint: { x: 0, y: 0 }, entities: [line('k1', 'HW', 1)] };
  leaf.entities.push(insert('l2', 'KNOB'));
  const frame: BlockDefinition = {
    name: 'FRAME',
    basePoint: { x: 0, y: 0 },
    attDefs: [{ tag: 'TAG', prompt: 'Tag', defaultValue: 'D1', position: { x: 0, y: -5 }, height: 2.5 }],
    entities: [line('f1', 'DOORS', frameLength), insert('f2', 'LEAF')],
  };
  return {
    ...doc,
    settings: { ...doc.settings, units },
    layers: [...doc.layers, { ...doc.layers[0], name: 'DOORS', color: '#ff0000', handle: 'A1' }, { ...doc.layers[0], name: 'HW', color: '#00ff00' }],
    blocks: { FRAME: frame, LEAF: leaf, KNOB: knob, '*U1': { name: '*U1', basePoint: { x: 0, y: 0 }, entities: [line('u', '0', 1)] } },
  };
}

class MemoryStorage {
  data = new Map<string, string>();
  fail: null | 'quota' | 'other' = null;
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (this.fail === 'quota') throw Object.assign(new Error('full'), { name: 'QuotaExceededError' });
    if (this.fail === 'other') throw new Error('denied');
    this.data.set(k, v);
  }
}

describe('My Blocks library (mine-blokke-vaek-01)', () => {
  it('saves a block with every nested block, the layers it uses and the drawing unit', () => {
    const doc = drawing('cm');
    expect(savableBlockNames(doc)).toEqual(['FRAME', 'LEAF', 'KNOB']);
    expect(Object.keys(nestedBlocks(doc.blocks, 'FRAME')).sort()).toEqual(['KNOB', 'LEAF']);
    const e = entryFromDrawing(doc, 'FRAME', 'id1', 'now');
    expect(e.unit).toBe('cm');
    expect(e.block.attDefs?.[0].defaultValue).toBe('D1');
    expect(Object.keys(e.nested).sort()).toEqual(['KNOB', 'LEAF']);
    expect(e.layers.map((l) => [l.name, l.color])).toEqual([['DOORS', '#ff0000'], ['HW', '#00ff00']]);
    expect(e.layers[0].handle).toBeUndefined();
    // a copy: later drawing edits do not change the library entry
    doc.blocks.FRAME.entities.length = 0;
    expect(e.block.entities).toHaveLength(2);
  });

  it('keeps the library in storage for every drawing and reports a failing write', () => {
    const store = new MemoryStorage();
    const doc = drawing('cm');
    const entries = savableBlockNames(doc).map((n, i) => entryFromDrawing(doc, n, `id${i}`, 'now'));
    expect(writeMyBlocks(entries, store)).toEqual({ ok: true });
    expect(readMyBlocks(store).map((e) => e.name)).toEqual(['FRAME', 'LEAF', 'KNOB']);
    store.fail = 'quota';
    expect(writeMyBlocks([], store)).toEqual({ ok: false, reason: 'quota' });
    store.fail = 'other';
    expect(writeMyBlocks([], store)).toEqual({ ok: false, reason: 'unavailable' });
    expect(writeMyBlocks([], null)).toEqual({ ok: false, reason: 'unavailable' });
    expect(readMyBlocks(store)).toHaveLength(3);
  });

  it('drops stored entries that fail the drawing checks', () => {
    const store = new MemoryStorage();
    const good = entryFromDrawing(drawing('mm'), 'KNOB', 'g', 'now');
    store.data.set(MY_BLOCKS_STORAGE_KEY, JSON.stringify({ version: 1, blocks: [good, { ...good, id: 'b', name: 'BAD', unit: 'parsec' }, { id: 'p', name: '__proto__', block: {} }] }));
    expect(readMyBlocks(store).map((e) => e.name)).toEqual(['KNOB']);
    store.data.set(MY_BLOCKS_STORAGE_KEY, '{not json');
    expect(readMyBlocks(store)).toEqual([]);
  });

  it('asks before a different block replaces one of the same name, and skips an identical one', () => {
    const lib = [entryFromDrawing(drawing('cm'), 'FRAME', 'a', 'now'), entryFromDrawing(drawing('cm'), 'LEAF', 'b', 'now')];
    const other = drawing('mm', 40);
    const incoming = ['FRAME', 'LEAF', 'KNOB'].map((n) => entryFromDrawing(other, n, `n-${n}`, 'later'));
    const plan = planSave(lib, incoming);
    expect(plan.conflicts.map((e) => e.name)).toEqual(['FRAME', 'LEAF']); // LEAF differs only by unit: still different
    expect(plan.fresh.map((e) => e.name)).toEqual(['KNOB']);
    const same = planSave(lib, [entryFromDrawing(drawing('cm'), 'LEAF', 'x', 'later')]);
    expect(same).toEqual({ fresh: [], conflicts: [], unchanged: ['LEAF'] });
    const kept = applySave(lib, plan, 'keep');
    expect(kept.map((e) => e.name)).toEqual(['FRAME', 'LEAF', 'FRAME_2', 'LEAF_2', 'KNOB']);
    expect(kept[0]).toBe(lib[0]);
    const replaced = applySave(lib, plan, 'replace');
    expect(replaced.map((e) => [e.id, e.name, e.unit])).toEqual([['a', 'FRAME', 'mm'], ['b', 'LEAF', 'mm'], ['n-KNOB', 'KNOB', 'mm']]);
  });

  it('renames and deletes entries without touching drawings', () => {
    const lib = [entryFromDrawing(drawing('cm'), 'FRAME', 'a', 'now'), entryFromDrawing(drawing('cm'), 'KNOB', 'b', 'now')];
    expect(renameEntry(lib, 'a', '  ')).toEqual({ error: 'empty' });
    expect(renameEntry(lib, 'a', 'knob')).toEqual({ error: 'taken' });
    expect(renameEntry(lib, 'a', 'LEAF')).toEqual({ error: 'nested' });
    const out = renameEntry(lib, 'a', 'Door frame');
    expect('entries' in out && out.entries[0].name === 'Door frame' && out.entries[0].block.name === 'Door frame').toBe(true);
    expect(deleteEntry(lib, 'a').map((e) => e.id)).toEqual(['b']);
  });

  it('writes My Blocks to a file and reads them back with new ids', () => {
    const lib = [entryFromDrawing(drawing('in'), 'FRAME', 'a', 'now')];
    let n = 0;
    const back = parseMyBlocksFile(myBlocksFileText(lib), () => `new${++n}`);
    expect(back).toHaveLength(1);
    expect(back[0]).toEqual({ ...lib[0], id: 'new1' });
    expect(() => parseMyBlocksFile('{"format":"Free2dCad"}', () => 'x')).toThrow();
    expect(() => parseMyBlocksFile('nope', () => 'x')).toThrow();
  });

  it('places an entry with its nested blocks and missing layers; asks only for a different block of the same name', () => {
    const entry = entryFromDrawing(drawing('cm'), 'FRAME', 'a', 'now');
    const blank = createBlankDocument('New');
    expect(insertConflicts(blank, entry)).toEqual([]);
    const fresh = prepareInsert(blank, entry, 'keep');
    expect(fresh.rootName).toBe('FRAME');
    expect(Object.keys(fresh.defs).sort()).toEqual(['FRAME', 'KNOB', 'LEAF']);
    expect(fresh.layers.map((l) => l.name)).toEqual(['DOORS', 'HW']);

    // the drawing has its own FRAME (different) and the same LEAF and KNOB, and a layer "doors" already
    const own = drawing('mm', 40);
    own.layers = own.layers.map((l) => (l.name === 'DOORS' ? { ...l, name: 'doors', color: '#123456' } : l));
    expect(insertConflicts(own, entry)).toEqual(['FRAME']);
    const keep = prepareInsert(own, entry, 'keep');
    expect(keep.rootName).toBe('FRAME_2');
    expect(Object.keys(keep.defs)).toEqual(['FRAME_2']); // LEAF and KNOB are reused
    expect(keep.layers).toEqual([]); // "doors" is the same layer; its colour stays
    const replace = prepareInsert(own, entry, 'replace');
    expect(replace.rootName).toBe('FRAME');
    expect(Object.keys(replace.defs)).toEqual(['FRAME']);
  });

  it('renames references when a nested block of the same name differs and the user keeps both', () => {
    const entry = entryFromDrawing(drawing('cm'), 'FRAME', 'a', 'now');
    const doc = createBlankDocument('New');
    doc.blocks = { LEAF: { name: 'LEAF', basePoint: { x: 0, y: 0 }, entities: [line('x', '0', 99)] } };
    expect(insertConflicts(doc, entry)).toEqual(['LEAF']);
    const keep = prepareInsert(doc, entry, 'keep');
    expect(keep.rootName).toBe('FRAME');
    expect(Object.keys(keep.defs).sort()).toEqual(['FRAME', 'KNOB', 'LEAF_2']);
    expect(keep.defs.FRAME.entities.find((e) => e.type === 'insert')).toMatchObject({ blockName: 'LEAF_2' });
    expect(keep.defs.LEAF_2.entities.find((e) => e.type === 'insert')).toMatchObject({ blockName: 'KNOB' });
    expect(entry.block.entities.find((e) => e.type === 'insert')).toMatchObject({ blockName: 'LEAF' }); // entry unchanged
  });

  it('shows the blocks a block holds in its tile preview (size includes them)', () => {
    const entry = entryFromDrawing(drawing('cm'), 'FRAME', 'a', 'now');
    const shown = previewBlock(entry);
    expect(shown.name).toBe('FRAME');
    expect(shown.entities.filter((e) => e.type === 'line')).toHaveLength(3); // frame, leaf, knob
    expect(shown.entities.some((e) => e.type === 'insert')).toBe(false);
    expect(entry.block.entities).toHaveLength(2); // the entry itself is unchanged
    const knob = entryFromDrawing(drawing('cm'), 'KNOB', 'k', 'now');
    expect(previewBlock(knob)).toBe(knob.block);
  });

  it('tells for each chosen block whether it is new, already saved like this, or a different block of that name (mine-blokke-valg-01)', () => {
    const lib = [entryFromDrawing(drawing('cm'), 'FRAME', 'a', 'now'), entryFromDrawing(drawing('cm'), 'KNOB', 'b', 'now')];
    const doc = drawing('cm', 40); // FRAME is longer here; LEAF is new; KNOB is the same
    expect(saveStatusOf(lib, doc, ['FRAME', 'LEAF', 'KNOB'])).toEqual({ FRAME: 'different', LEAF: 'new', KNOB: 'same' });
    expect(saveStatusOf(lib, { ...doc, settings: { ...doc.settings, units: 'in' } }, ['KNOB'])).toEqual({ KNOB: 'different' });
    // saving one chosen block keeps its nested blocks and leaves the others out of My Blocks
    const plan = planSave([], [entryFromDrawing(doc, 'LEAF', 'n', 'now')]);
    const next = applySave([], plan, 'keep');
    expect(next.map((e) => e.name)).toEqual(['LEAF']);
    expect(Object.keys(next[0].nested)).toEqual(['KNOB']);
  });

  it('places a block saved in a drawing by beta.38 with the blocks it held, from the data beta.38 saved (mine-blokke-valg-01)', () => {
    const old = drawing('in');
    // beta.38 kept "My Blocks" inside the drawing: a folder with a copy of every block at that time.
    const folder = { id: 'pal1', name: 'My Blocks', blocks: structuredClone(old.blocks) };
    const doc = { ...createBlankDocument('Later'), settings: { ...old.settings, units: 'in' as const }, layers: old.layers };
    const { entry, missing } = legacyFolderEntry(doc, folder, 'FRAME');
    expect(missing).toEqual([]);
    expect(entry.unit).toBe('in');
    expect(Object.keys(entry.nested).sort()).toEqual(['KNOB', 'LEAF']);
    expect(entry.block.attDefs?.[0].defaultValue).toBe('D1');
    const prep = prepareInsert(doc, entry, 'keep');
    expect(Object.keys(prep.defs).sort()).toEqual(['FRAME', 'KNOB', 'LEAF']);
  });

  it('names the blocks inside an old block that were never saved, instead of placing a broken block', () => {
    const old = drawing('mm');
    const { KNOB: _gone, ...blocks } = structuredClone(old.blocks);
    const folder = { id: 'pal1', name: 'My Blocks', blocks };
    expect(legacyFolderEntry(createBlankDocument('Later'), folder, 'FRAME').missing).toEqual(['KNOB']);
    // a block the drawing itself still has is not missing
    const withKnob = { ...createBlankDocument('Later'), blocks: { KNOB: old.blocks.KNOB } };
    expect(legacyFolderEntry(withKnob, folder, 'FRAME').missing).toEqual([]);
  });

  it('keeps stored entries it cannot read when it writes the library, so nothing saved earlier is lost', () => {
    const store = new MemoryStorage();
    const good = entryFromDrawing(drawing('mm'), 'KNOB', 'g', 'now');
    const unknown = { ...good, id: 'u', name: 'FUTURE', unit: 'parsec' };
    store.data.set(MY_BLOCKS_STORAGE_KEY, JSON.stringify({ version: 1, blocks: [good, unknown] }));
    expect(readMyBlocks(store).map((e) => e.name)).toEqual(['KNOB']);
    const added = entryFromDrawing(drawing('mm'), 'LEAF', 'n', 'now');
    expect(writeMyBlocks([...readMyBlocks(store), added], store)).toEqual({ ok: true });
    const raw = JSON.parse(store.data.get(MY_BLOCKS_STORAGE_KEY)!).blocks.map((e: { name: string }) => e.name);
    expect(raw).toEqual(['KNOB', 'LEAF', 'FUTURE']);
    // deleting a readable entry still deletes it
    writeMyBlocks(readMyBlocks(store).filter((e) => e.name !== 'KNOB'), store);
    expect(JSON.parse(store.data.get(MY_BLOCKS_STORAGE_KEY)!).blocks.map((e: { name: string }) => e.name)).toEqual(['LEAF', 'FUTURE']);
  });

  it('lists the named blocks of another file to fetch: no anonymous, layout or external-reference blocks (mine-blokke-valg-01)', () => {
    const src = drawing('mm');
    src.blocks['*Paper_Space'] = { name: '*Paper_Space', basePoint: { x: 0, y: 0 }, entities: [line('p', '0', 1)] };
    src.blocks.XR = { name: 'XR', basePoint: { x: 0, y: 0 }, entities: [line('x', '0', 1)], xref: { path: 'other.dwg' } };
    expect(blocksToFetch(src)).toEqual(['FRAME', 'KNOB', 'LEAF']);
  });

  it('fetches the ticked blocks of another file into the drawing with their nested blocks, fields and layers', () => {
    const src = drawing('mm');
    const doc = createBlankDocument('Target');
    expect(importStatusOf(doc, src, ['FRAME', 'KNOB'], 1)).toEqual({ FRAME: 'new', KNOB: 'new' });
    const plan = planBlockImport(doc, src, ['FRAME'], 'keep', 1);
    expect(plan.roots).toEqual(['FRAME']);
    expect(Object.keys(plan.defs).sort()).toEqual(['FRAME', 'KNOB', 'LEAF']);
    expect(plan.defs.FRAME.attDefs?.[0].defaultValue).toBe('D1');
    expect(plan.layers.map((l) => l.name)).toEqual(['DOORS', 'HW']);
    // two ticked blocks that share a nested block bring it once
    const both = planBlockImport(doc, src, ['FRAME', 'LEAF'], 'keep', 1);
    expect(both.roots).toEqual(['FRAME', 'LEAF']);
    expect(Object.keys(both.defs).sort()).toEqual(['FRAME', 'KNOB', 'LEAF']);
  });

  it('gives a block from an inch file the right size in a mm drawing', () => {
    const src = drawing('in', 2); // FRAME line 2 in long
    const doc = createBlankDocument('Target'); // mm
    const plan = planBlockImport(doc, src, ['FRAME'], 'keep', 25.4);
    const frameLine = plan.defs.FRAME.entities.find((e) => e.type === 'line') as unknown as { p2: { x: number } };
    expect(frameLine.p2.x).toBeCloseTo(50.8, 9);
    expect(plan.defs.FRAME.attDefs?.[0].height).toBeCloseTo(2.5 * 25.4, 9);
    const leafLine = plan.defs.LEAF.entities.find((e) => e.type === 'line') as unknown as { p2: { x: number } };
    expect(leafLine.p2.x).toBeCloseTo(20 * 25.4, 9);
  });

  it('asks before a fetched block replaces a different one of the same name, and skips an identical one', () => {
    const src = drawing('mm');
    const doc = { ...createBlankDocument('Target'), blocks: { FRAME: { name: 'FRAME', basePoint: { x: 0, y: 0 }, entities: [line('o', '0', 99)] }, KNOB: structuredClone(src.blocks.KNOB) } };
    expect(importStatusOf(doc, src, ['FRAME', 'KNOB', 'LEAF'], 1)).toEqual({ FRAME: 'different', KNOB: 'same', LEAF: 'new' });
    const keep = planBlockImport(doc, src, ['FRAME'], 'keep', 1);
    expect(keep.roots).toEqual(['FRAME_2']);
    expect(Object.keys(keep.defs).sort()).toEqual(['FRAME_2', 'LEAF']); // KNOB is the same: reused
    const replace = planBlockImport(doc, src, ['FRAME'], 'replace', 1);
    expect(replace.roots).toEqual(['FRAME']);
    expect(replace.defs.FRAME.entities).toHaveLength(2);
  });
});
