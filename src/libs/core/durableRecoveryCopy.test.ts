// gendan-varig-kopi-01: every recovery copy is kept twice (localStorage + durable IndexedDB); at start the newest
// whole copy of each slot is shown, a half-written or damaged copy never wins over an older whole one, no slot is
// listed twice, and copies written by beta.38 (without recorded sizes) still count as whole.
import { afterEach, describe, expect, it } from 'vitest';
import {
  AUTOSAVE_INDEX_KEY,
  deleteRecoveryCopy,
  detachOwnAutosaveForRecovery,
  detachOwnLargeAutosaveIdb,
  instanceAutosaveKey,
  isWholeRecoveryCopy,
  listLargeAutosavesIdb,
  listRecoverableAutosaves,
  listRecoveryCopies,
  pickNewestWholeCopies,
  readAutosaveIndex,
  rewriteRecoveryCopy,
  writeInstanceAutosave,
  writeLargeAutosaveIdb,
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

/** Minimal in-memory IndexedDB shim for testing durable tombstones & failure modes without extra dependencies. */
function installFakeIndexedDb(opts: { failPut?: (val: Record<string, unknown>) => boolean } = {}) {
  const rows = new Map<string, Record<string, unknown>>();
  const storeNames = new Set<string>();
  const fire = (fn: (() => void) | null | undefined) => {
    if (fn) queueMicrotask(fn);
  };
  const fakeIdb = {
    open: () => {
      const req: Record<string, unknown> = {};
      const db = {
        objectStoreNames: { contains: (n: string) => storeNames.has(n) },
        createObjectStore: (n: string) => { storeNames.add(n); return {}; },
        close: () => {},
        transaction: () => {
          let failed = false;
          const tx: Record<string, unknown> = { oncomplete: null, onerror: null, onabort: null };
          const scheduleEnd = () => {
            if ((tx as { _scheduled?: boolean })._scheduled) return;
            (tx as { _scheduled?: boolean })._scheduled = true;
            queueMicrotask(() => queueMicrotask(() => {
              if (failed) (tx.onerror as (() => void) | null)?.();
              else (tx.oncomplete as (() => void) | null)?.();
            }));
          };
          tx.objectStore = () => ({
            get: (key: string) => {
              const r: Record<string, unknown> = { result: rows.get(key) };
              fire(() => (r.onsuccess as (() => void) | null)?.());
              scheduleEnd();
              return r;
            },
            getAll: () => {
              const r: Record<string, unknown> = { result: [...rows.values()] };
              fire(() => (r.onsuccess as (() => void) | null)?.());
              scheduleEnd();
              return r;
            },
            put: (val: Record<string, unknown>) => {
              if (opts.failPut?.(val)) {
                failed = true;
                scheduleEnd();
                return {};
              }
              rows.set(String(val.id), val);
              scheduleEnd();
              return {};
            },
            delete: (key: string) => {
              rows.delete(key);
              scheduleEnd();
              return {};
            },
          });
          return tx;
        },
      };
      req.result = db;
      queueMicrotask(() => {
        if (!storeNames.has('snapshots')) (req.onupgradeneeded as (() => void) | null)?.();
        (req.onsuccess as (() => void) | null)?.();
      });
      return req;
    },
  };
  const orig = (globalThis as Record<string, unknown>).indexedDB;
  Object.defineProperty(globalThis, 'indexedDB', { value: fakeIdb, configurable: true, writable: true });
  return {
    rows,
    restore: () => {
      if (orig === undefined) delete (globalThis as Record<string, unknown>).indexedDB;
      else Object.defineProperty(globalThis, 'indexedDB', { value: orig, configurable: true, writable: true });
    },
  };
}

describe('durable deletion tombstones (prevent resurrected localStorage ghosts after crash)', () => {
  let cleanupIdb: (() => void) | null = null;
  afterEach(() => {
    cleanupIdb?.();
    cleanupIdb = null;
  });

  it('Req 1 & 2: deleteRecoveryCopy writes a raw-less IDB tombstone that filters stale localStorage ghosts (updatedAt <= deletedAt), never filters copies without readable time or IDB copies, and falls back to delete if tombstone write fails', async () => {
    const store = new MemStore();
    const idbEnv = installFakeIndexedDb();
    cleanupIdb = idbEnv.restore;

    // Simulate two crashed windows written to both localStorage (stale flush) and IDB
    const w1Stale = doc('W1', 5);
    const w1Fresh = doc('W1', 6);
    writeInstanceAutosave('inst_w1', 'W1', w1Stale, store, 4000);
    await writeLargeAutosaveIdb('inst_w1', 'W1', w1Fresh, 5000);

    // Restore / Discard / Ctrl+S calls deleteRecoveryCopy
    await deleteRecoveryCopy('inst_w1', undefined, store, 5500);

    // Tombstone exists on the same key with NO raw drawing data
    const tomb = idbEnv.rows.get('inst_w1');
    expect(tomb).toBeDefined();
    expect(tomb?.raw).toBeUndefined();
    expect(tomb?.deletedAt).toBeGreaterThanOrEqual(5500);

    // Simulate browser crash before localStorage flush: stale copy reappears in localStorage!
    writeInstanceAutosave('inst_w1', 'W1', w1Stale, store, 4000);
    // Also put a copy with unreadable/0 timestamp in another tombstoned slot -> MUST still be shown (Req 2)
    await deleteRecoveryCopy('inst_notime', undefined, store, 5500);
    store.setItem(instanceAutosaveKey('inst_notime'), doc('NoTime', 2));
    store.setItem(
      AUTOSAVE_INDEX_KEY,
      JSON.stringify([
        ...readAutosaveIndex(store),
        { id: 'inst_notime', name: 'NoTime', updatedAt: 0 },
      ]),
    );

    // Advance past LIVE_HEARTBEAT_TTL_MS (180s) to simulate crashed/non-live windows (< 10 min tombstone TTL)
    const listed = await listRecoveryCopies('inst_new', 5500 + 200_000, store);
    expect(listed.map((c) => c.id)).not.toContain('inst_w1');
    expect(listed.map((c) => c.id)).toContain('inst_notime');
    // Stale ghost was opportunistically cleaned from localStorage too
    expect(store.getItem(instanceAutosaveKey('inst_w1'))).toBeNull();

    // Older versions (listLargeAutosavesIdb checks `if (!r.raw) continue`) ignore tombstones without error
    const idbOnly = await listLargeAutosavesIdb('inst_new', 6000);
    expect(idbOnly).toHaveLength(0);

    // Fallback when tombstone write fails: deletes the existing IDB record as before
    cleanupIdb();
    const failEnv = installFakeIndexedDb({ failPut: (val) => val.deletedAt !== undefined });
    cleanupIdb = failEnv.restore;
    await writeLargeAutosaveIdb('inst_fb', 'FB', doc('FB', 2), 1000);
    expect(failEnv.rows.has('inst_fb')).toBe(true);
    await deleteRecoveryCopy('inst_fb', undefined, store, 2000);
    expect(failEnv.rows.has('inst_fb')).toBe(false);
  });

  it('Req 3: a new copy in the same slot replaces the tombstone in the same transaction even when the clock moved backwards (both IDB-writable and localStorage-only)', async () => {
    const store = new MemStore();
    const idbEnv = installFakeIndexedDb();
    cleanupIdb = idbEnv.restore;

    await writeLargeAutosaveIdb('inst_clk', 'Clk', doc('Clk', 2), 9000);
    await deleteRecoveryCopy('inst_clk', undefined, store, 10000);
    expect(idbEnv.rows.get('inst_clk')?.deletedAt).toBe(10000);

    // Clock turns backwards to 4000; new write in the SAME slot replaces the tombstone atomically
    const w1 = writeRecoveryCopy('inst_clk', 'ClkNew', doc('ClkNew', 3), { localStore: store, nowMs: 4000 });
    expect(await w1.durable).toBe(true);
    expect(idbEnv.rows.get('inst_clk')?.deletedAt).toBeUndefined();
    expect(idbEnv.rows.get('inst_clk')?.raw).toBeDefined();
    const listed1 = await listRecoveryCopies('inst_other', 4000 + 200_000, store);
    expect(listed1.map((c) => c.id)).toContain('inst_clk');

    // Now test clock moved backwards when ONLY localStorage can be written (IDB put fails with quota error)
    cleanupIdb();
    let blockRealPut = false;
    const quotaEnv = installFakeIndexedDb({ failPut: (val) => blockRealPut && val.raw !== undefined });
    cleanupIdb = quotaEnv.restore;
    const store2 = new MemStore();
    await deleteRecoveryCopy('inst_ls_only', undefined, store2, 10000);
    expect(quotaEnv.rows.get('inst_ls_only')?.deletedAt).toBe(10000);

    blockRealPut = true;
    const w2 = writeRecoveryCopy('inst_ls_only', 'OnlyLS', doc('OnlyLS', 4), { localStore: store2, nowMs: 3000 });
    expect(w2.local).toBe(true);
    expect(await w2.durable).toBe(false);
    // The stale tombstone was cleared so the localStorage-only copy with an earlier clock is NOT hidden!
    expect(quotaEnv.rows.has('inst_ls_only')).toBe(false);
    const listed2 = await listRecoveryCopies('inst_other', 3000 + 200_000, store2);
    expect(listed2.map((c) => c.id)).toContain('inst_ls_only');
  });

  it('Req 4: rewriteRecoveryCopy keeps updatedAt and its durable IDB copy beats a resurrected old localStorage copy of the same time', async () => {
    const store = new MemStore();
    const idbEnv = installFakeIndexedDb();
    cleanupIdb = idbEnv.restore;

    const twoDocs = JSON.stringify({
      format: 'Free2dCadBundle',
      schemaVersion: 1,
      drawings: [
        { name: 'A', data: doc('A', 3) },
        { name: 'B', data: doc('B', 4) },
      ],
    });
    const oneDocLeft = doc('B', 4);
    writeInstanceAutosave('inst_rw', 'A + B', twoDocs, store, 7000);
    await writeLargeAutosaveIdb('inst_rw', 'A + B', twoDocs, 7000);

    // Partial restore rewrites IDB keeping updatedAt=7000 and removes localStorage copy
    expect(await rewriteRecoveryCopy('inst_rw', 'B', oneDocLeft, 7000, store)).toBe(true);
    // Simulate crash before localStorage flush: old twoDocs resurrects with the SAME updatedAt=7000
    writeInstanceAutosave('inst_rw', 'A + B', twoDocs, store, 7000);

    const listed = await listRecoveryCopies('inst_other', 7000 + 200_000, store);
    expect(listed).toHaveLength(1);
    expect(listed[0].isIdb).toBe(true);
    expect(listed[0].name).toBe('B');
  });

  it('Req 5: old tombstones are pruned once no longer useful, never evict real copies, and beta.38 copies still restore', async () => {
    const store = new MemStore();
    const idbEnv = installFakeIndexedDb();
    cleanupIdb = idbEnv.restore;

    // 10 deleted slots must NEVER evict a real unsaved copy (MAX_INACTIVE_AUTOSAVE_SLOTS = 8)
    await writeLargeAutosaveIdb('real_slot', 'Real', doc('Real', 5), 1000);
    for (let i = 0; i < 10; i++) {
      await deleteRecoveryCopy(`old_tomb_${i}`, undefined, store, 2000 + i);
    }
    // Writing a new real copy triggers pruning: real_slot stays intact, expired tombstones with no LS ghost are pruned
    await writeLargeAutosaveIdb('active_slot', 'Active', doc('Active', 1), 2000 + 60 * 60 * 1000);
    expect(idbEnv.rows.has('real_slot')).toBe(true);
    expect(idbEnv.rows.has('old_tomb_0')).toBe(false);

    // Beta.38 localStorage copy (no chars field, no IDB entry) still lists cleanly alongside tombstones
    store.setItem(instanceAutosaveKey('b38_slot'), doc('Beta38', 2));
    store.setItem(AUTOSAVE_INDEX_KEY, JSON.stringify([{ id: 'b38_slot', name: 'Beta38', updatedAt: 500 }]));
    const listed = await listRecoveryCopies('active_slot', 2000 + 60 * 60 * 1000, store);
    expect(listed.map((c) => c.id)).toContain('b38_slot');
    expect(listed.map((c) => c.id)).toContain('real_slot');
  });

  it('Safety 1: a failed IDB write never deletes an existing whole IDB copy on the same slot', async () => {
    let failWrites = false;
    const idbEnv = installFakeIndexedDb({ failPut: (val) => failWrites && val.raw !== undefined });
    cleanupIdb = idbEnv.restore;

    const goodCopy = doc('BigPlate', 6);
    expect(await writeLargeAutosaveIdb('inst_big', 'BigPlate', goodCopy, 1000)).toBe(true);
    expect(idbEnv.rows.get('inst_big')?.raw).toBeDefined();

    // Next write fails (e.g. quota full): the previous whole copy MUST stay intact!
    failWrites = true;
    expect(await writeLargeAutosaveIdb('inst_big', 'BigPlate', doc('BigPlate', 7), 2000)).toBe(false);
    expect(idbEnv.rows.has('inst_big')).toBe(true);
    expect(idbEnv.rows.get('inst_big')?.raw).toBeDefined();
    expect(idbEnv.rows.get('inst_big')?.updatedAt).toBe(1000);
  });

  it('Safety 2: restore without durable IDB confirmation writes no tombstone so a crash before localStorage flush still finds the drawing', async () => {
    const store = new MemStore();
    let blockNewSlot = false;
    const idbEnv = installFakeIndexedDb({ failPut: (val) => blockNewSlot && val.id === 'inst_dst' });
    cleanupIdb = idbEnv.restore;

    const saved = doc('Work', 4);
    writeInstanceAutosave('inst_src', 'Work', saved, store, 1000);
    await writeLargeAutosaveIdb('inst_src', 'Work', saved, 1000);

    // Restore writes new window copy, but IDB fails (only localStorage succeeded -> durableOwn = false)
    blockNewSlot = true;
    const written = writeRecoveryCopy('inst_dst', 'Work', saved, { localStore: store, nowMs: 2000 });
    const durableOk = await written.durable;
    expect(written.local).toBe(true);
    expect(durableOk).toBe(false);

    // Source copy is deleted WITHOUT a tombstone because the new copy is not durably confirmed
    await deleteRecoveryCopy('inst_src', undefined, store, 2100, { writeTombstone: durableOk });
    expect(idbEnv.rows.has('inst_src')).toBe(false);

    // Browser crashes before localStorage flushes: inst_dst never reached disk, old inst_src stays on disk
    const postCrashStore = new MemStore();
    writeInstanceAutosave('inst_src', 'Work', saved, postCrashStore, 1000);
    const listed = await listRecoveryCopies('inst_after', 2100 + 200_000, postCrashStore);
    expect(listed.map((c) => c.id)).toContain('inst_src');
  });

  it('Safety 3: same window ID on browser restart detaches the tombstone to targetId so stale localStorage copies do not reappear after Ctrl+S or Restore (and keeps tombstone without targetId)', async () => {
    const store = new MemStore();
    const idbEnv = installFakeIndexedDb();
    cleanupIdb = idbEnv.restore;

    // 1. Ctrl+S deletes inst_same -> tombstone at inst_same (deletedAt = 5000)
    writeInstanceAutosave('inst_same', 'Saved', doc('Saved', 3), store, 4000);
    await writeLargeAutosaveIdb('inst_same', 'Saved', doc('Saved', 3), 4000);
    await deleteRecoveryCopy('inst_same', undefined, store, 5000);
    expect(idbEnv.rows.get('inst_same')?.deletedAt).toBe(5000);

    // Without targetId, detachOwnLargeAutosaveIdb leaves the tombstone in place
    expect(await detachOwnLargeAutosaveIdb('inst_same', 5500, null)).toBe(false);
    expect(idbEnv.rows.get('inst_same')?.deletedAt).toBe(5000);

    // Crash before localStorage flush + browser restores the SAME window ID ('inst_same')!
    writeInstanceAutosave('inst_same', 'Saved', doc('Saved', 3), store, 4000);
    const targetId = detachOwnAutosaveForRecovery('inst_same', store, 6000);
    expect(targetId).toMatch(/^rec_/);
    expect(await detachOwnLargeAutosaveIdb('inst_same', 6000, targetId)).toBe(true);
    expect(idbEnv.rows.has('inst_same')).toBe(false);
    expect(idbEnv.rows.get(targetId!)?.deletedAt).toBe(5000);
    const listedAfterSave = await listRecoveryCopies('inst_same', 6000 + 200_000, store);
    expect(listedAfterSave.map((c) => c.id)).not.toContain(targetId);

    // 2. Same scenario after Restore (source slot detached under same window ID on restart)
    writeInstanceAutosave('inst_restored', 'Restored', doc('Restored', 5), store, 7000);
    await writeLargeAutosaveIdb('inst_restored', 'Restored', doc('Restored', 5), 7000);
    await deleteRecoveryCopy('inst_restored', undefined, store, 8000, { writeTombstone: true });
    writeInstanceAutosave('inst_restored', 'Restored', doc('Restored', 5), store, 7000);
    const targetId2 = detachOwnAutosaveForRecovery('inst_restored', store, 9000);
    expect(await detachOwnLargeAutosaveIdb('inst_restored', 9000, targetId2)).toBe(true);
    const listedAfterRestore = await listRecoveryCopies('inst_restored', 9000 + 200_000, store);
    expect(listedAfterRestore.map((c) => c.id)).not.toContain(targetId2);
  });
});
