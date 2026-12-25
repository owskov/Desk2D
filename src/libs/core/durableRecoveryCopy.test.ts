// gendan-varig-kopi-01: every recovery copy is kept twice (localStorage + durable IndexedDB); at start the newest
// whole copy of each slot is shown, a half-written or damaged copy never wins over an older whole one, no slot is
// listed twice, and copies written by beta.38 (without recorded sizes) still count as whole.
import { describe, expect, it } from 'vitest';
import {
  AUTOSAVE_INDEX_KEY,
  deleteRecoveryCopy,
  detachOwnAutosaveForRecovery,
  instanceAutosaveKey,
  isWholeRecoveryCopy,
  listRecoverableAutosaves,
  pickNewestWholeCopies,
  readAutosaveIndex,
  rewriteRecoveryCopy,
  writeInstanceAutosave,
  writeRecoveryCopy,
  type AnyRecoverableAutosave,
  type StorageLike,
} from './instanceAutosave';

class MemStore implements StorageLike {
  data = new Map<string, string>();
  get length() { return this.data.size; }
  key(i: number) { return [...this.data.keys()][i] ?? null; }
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, v); }
  removeItem(k: string) { this.data.delete(k); }
}

const doc = (name: string, n: number) => JSON.stringify({
  format: 'Free2dCad', schemaVersion: 4,
  document: { name, entities: Array.from({ length: n }, (_, i) => ({ id: `e${i}`, type: 'line' })), layers: [] },
});
const ls = (id: string, raw: string, updatedAt: number, extra: Partial<AnyRecoverableAutosave> = {}): AnyRecoverableAutosave =>
  ({ id, name: id, raw, updatedAt, ...extra }) as AnyRecoverableAutosave;
const idb = (id: string, raw: string, updatedAt: number, extra: Record<string, unknown> = {}): AnyRecoverableAutosave => {
  const blob = new Blob([raw], { type: 'application/json' });
  return { id, name: id, raw: blob, updatedAt, isIdb: true, bytes: blob.size, ...extra } as AnyRecoverableAutosave;
};

describe('gendan-varig-kopi-01 newest whole copy per slot', () => {
  it('picks the newer durable copy when localStorage on disk is older (the crash case), one line per slot', async () => {
    const out = await pickNewestWholeCopies([ls('inst_a', doc('A', 1), 1000, { chars: doc('A', 1).length }), idb('inst_a', doc('A', 5), 5000)]);
    expect(out).toHaveLength(1);
    expect(out[0].isIdb).toBe(true);
    expect(out[0].updatedAt).toBe(5000);
  });

  it('never lets a half-written or damaged copy win over an older whole one', async () => {
    const whole = doc('A', 3);
    // Newer localStorage copy whose text was cut off (its recorded length does not match).
    const cut = whole.slice(0, 40);
    let out = await pickNewestWholeCopies([ls('s1', cut, 9000, { chars: whole.length }), idb('s1', whole, 4000)]);
    expect(out[0].updatedAt).toBe(4000);
    // Newer copy that is not readable JSON, no recorded size (as a damaged beta.38 copy).
    out = await pickNewestWholeCopies([ls('s2', '{"format":"Free2dCad","document":{', 9000), idb('s2', whole, 4000)]);
    expect(out[0].updatedAt).toBe(4000);
    // Newer durable copy whose stored blob has another size than recorded.
    out = await pickNewestWholeCopies([ls('s3', whole, 4000, { chars: whole.length }), idb('s3', whole, 9000, { bytes: 3 })]);
    expect(out[0].isIdb).toBeFalsy();
    expect(out[0].updatedAt).toBe(4000);
  });

  it('keeps the newest copy when none is whole, so the user sees it and can discard it', async () => {
    const out = await pickNewestWholeCopies([ls('s', '{bad', 2000), idb('s', '{worse', 3000)]);
    expect(out).toHaveLength(1);
    expect(out[0].updatedAt).toBe(3000);
  });

  it('on equal time prefers the durable copy (it replaces the other when a copy is rewritten)', async () => {
    const out = await pickNewestWholeCopies([ls('s', doc('A', 2), 7000), idb('s', doc('A', 1), 7000)]);
    expect(out[0].isIdb).toBe(true);
  });

  it('keeps different slots apart, newest first, and checks nothing when a slot has one copy', async () => {
    let checks = 0;
    const out = await pickNewestWholeCopies(
      [ls('a', '{not json', 1000), idb('b', doc('B', 1), 3000), ls('c', doc('C', 1), 2000)],
      async () => { checks++; return true; },
    );
    expect(out.map((c) => c.id)).toEqual(['b', 'c', 'a']);
    expect(checks).toBe(0);
  });

  it('counts copies from beta.38 (no recorded sizes) as whole when readable', async () => {
    expect(await isWholeRecoveryCopy(ls('old', doc('Old', 2), 1))).toBe(true);
    const blob = new Blob([doc('Old', 2)]);
    expect(await isWholeRecoveryCopy({ id: 'old_idb', name: 'x', raw: blob, updatedAt: 1, isIdb: true } as AnyRecoverableAutosave)).toBe(true);
  });
});

describe('gendan-varig-kopi-01 recorded sizes and both stores', () => {
  it('records the text length in the index, keeps it when detached at boot, and lists it', () => {
    const store = new MemStore();
    const raw = doc('A', 4);
    expect(writeInstanceAutosave('inst_a', 'A', raw, store, 1000)).toBe(true);
    expect(readAutosaveIndex(store)[0].chars).toBe(raw.length);
    const rec = detachOwnAutosaveForRecovery('inst_a', store, 2000);
    expect(rec).toMatch(/^rec_/);
    expect(readAutosaveIndex(store).find((e) => e.id === rec)?.chars).toBe(raw.length);
    const listed = listRecoverableAutosaves('inst_b', store, 2000);
    expect(listed[0].chars).toBe(raw.length);
  });

  it('still lists and restores an index written by beta.38 (no chars field)', () => {
    const store = new MemStore();
    const raw = doc('Old', 2);
    store.setItem(instanceAutosaveKey('rec_old'), raw);
    store.setItem(AUTOSAVE_INDEX_KEY, JSON.stringify([{ id: 'rec_old', name: 'Old', updatedAt: 500 }]));
    const listed = listRecoverableAutosaves('inst_b', store, 1000);
    expect(listed).toHaveLength(1);
    expect(listed[0].raw).toBe(raw);
    expect(listed[0].chars).toBeUndefined();
  });

  it('without IndexedDB (private window, blocked storage) still writes localStorage and says the durable copy failed', async () => {
    const store = new MemStore();
    const w = writeRecoveryCopy('inst_p', 'P', doc('P', 1), { localStore: store, nowMs: 100 });
    expect(w.local).toBe(true);
    expect(await w.durable).toBe(false);
    expect(store.getItem(instanceAutosaveKey('inst_p'))).not.toBeNull();
  });

  it('rewrites and deletes the localStorage copy when IndexedDB is missing', async () => {
    const store = new MemStore();
    writeInstanceAutosave('rec_x', 'X', doc('X', 3), store, 100);
    expect(await rewriteRecoveryCopy('rec_x', 'X', doc('X', 1), 100, store)).toBe(true);
    expect(store.getItem(instanceAutosaveKey('rec_x'))).toBe(doc('X', 1));
    expect(readAutosaveIndex(store)[0]).toMatchObject({ id: 'rec_x', updatedAt: 100, chars: doc('X', 1).length });
    await deleteRecoveryCopy('rec_x', undefined, store);
    expect(store.getItem(instanceAutosaveKey('rec_x'))).toBeNull();
    expect(readAutosaveIndex(store)).toHaveLength(0);
  });
});
