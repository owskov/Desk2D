import { afterEach, describe, expect, it, vi } from 'vitest';
import { SaveTooLargeError } from './memoryGuard';
import {
  AUTOSAVE_INDEX_KEY,
  INSTANCE_AUTOSAVE_PREFIX,
  INSTANCE_ID_SESSION_KEY,
  LEGACY_AUTOSAVE_KEY,
  LIVE_HEARTBEAT_TTL_MS,
  LIVE_INSTANCES_KEY,
  MAX_INACTIVE_AUTOSAVE_SLOTS,
  WEB_LOCK_PREFIX,
  acquireInstanceWebLock,
  deleteAutosaveSlot,
  deleteLargeAutosaveIdb,
  deleteRecoveryCopy,
  detachOwnAutosaveForRecovery,
  detachOwnLargeAutosaveIdb,
  getOrCreateInstanceId,
  heartbeatInstance,
  instanceAutosaveKey,
  isHeavyAutosaveDoc,
  isWholeRecoveryCopy,
  listLargeAutosavesIdb,
  listRecoverableAutosaves,
  listRecoveryCopies,
  pickNewestWholeCopies,
  queryWebLockLiveIds,
  readAutosaveIndex,
  readBestAutosave,
  readLiveInstances,
  reconcileLiveInstancesWithLocks,
  releaseInstanceAutosave,
  rewriteRecoveryCopy,
  rewriteRecoverySlot,
  rotateInstanceId,
  runLargeAutosaveIdbWrite,
  sanitizeDrawingInfos,
  unmarkLiveInstance,
  writeInstanceAutosave,
  writeLargeAutosaveIdb,
  writeRecoveryCopy,
  type StorageLike,
} from './instanceAutosave';

/** Quota-enforcing in-memory StorageLike for deterministic full-storage and rollback tests. */
class QuotaStore implements StorageLike {
  data = new Map<string, string>();
  quotaChars = Infinity;
  failKeyPattern: RegExp | null = null;
  get length() {
    return this.data.size;
  }
  key(i: number) {
    return [...this.data.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (this.failKeyPattern?.test(k)) throw new DOMException('blocked', 'QuotaExceededError');
    let used = v.length;
    for (const [key, val] of this.data) {
      if (key !== k) used += val.length;
    }
    if (used > this.quotaChars) throw new DOMException('Quota exceeded', 'QuotaExceededError');
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
  snapshot(): Record<string, string> {
    return Object.fromEntries([...this.data.entries()].sort(([a], [b]) => a.localeCompare(b)));
  }
}

/** Minimal synchronous-request / microtask-commit in-memory IndexedDB mock implementing the subset used by instanceAutosave. */
function createFakeIndexedDb(opts: {
  failOpen?: boolean;
  failTxMode?: 'error' | 'abort' | 'throw' | null;
  failNextPut?: boolean;
} = {}) {
  const stores = new Map<string, Map<string, Record<string, unknown>>>();
  let failTxMode = opts.failTxMode ?? null;
  let failNextPut = opts.failNextPut ?? false;
  let failOpen = opts.failOpen ?? false;
  let lastDurability: string | undefined;

  const makeReq = <T>() => {
    const req: {
      result?: T;
      error?: unknown;
      onsuccess: ((ev?: unknown) => void) | null;
      onerror: ((ev?: unknown) => void) | null;
      onupgradeneeded: ((ev?: unknown) => void) | null;
    } = { onsuccess: null, onerror: null, onupgradeneeded: null };
    return req;
  };

  const factory = {
    open(_name: string, _version?: number) {
      const req = makeReq<unknown>();
      queueMicrotask(() => {
        if (failOpen) {
          req.error = new Error('IDB open failed');
          req.onerror?.();
          return;
        }
        const needUpgrade = !stores.has('slots');
        const db = {
          objectStoreNames: { contains: (n: string) => stores.has(n) },
          createObjectStore(n: string) {
            if (!stores.has(n)) stores.set(n, new Map());
            return {};
          },
          transaction(storeName: string, _mode: string, txOpts?: { durability?: string }) {
            lastDurability = txOpts?.durability;
            if (failTxMode === 'throw') throw new DOMException('IDB full', 'QuotaExceededError');
            const map = stores.get(storeName) ?? new Map<string, Record<string, unknown>>();
            stores.set(storeName, map);
            const tx: {
              oncomplete: (() => void) | null;
              onerror: (() => void) | null;
              onabort: (() => void) | null;
              objectStore: (name: string) => unknown;
            } = {
              oncomplete: null,
              onerror: null,
              onabort: null,
              objectStore() {
                return {
                  put(rec: Record<string, unknown>) {
                    const r = makeReq<unknown>();
                    if (failNextPut) {
                      failNextPut = false;
                      throw new DOMException('Quota exceeded', 'QuotaExceededError');
                    }
                    if (!failTxMode) map.set(String(rec.id), rec);
                    queueMicrotask(() => {
                      r.result = rec.id;
                      r.onsuccess?.();
                    });
                    return r;
                  },
                  get(id: string) {
                    const r = makeReq<unknown>();
                    queueMicrotask(() => {
                      r.result = map.get(id);
                      r.onsuccess?.();
                    });
                    return r;
                  },
                  getAll() {
                    const r = makeReq<unknown[]>();
                    queueMicrotask(() => {
                      r.result = [...map.values()];
                      r.onsuccess?.();
                    });
                    return r;
                  },
                  delete(id: string) {
                    const r = makeReq<undefined>();
                    if (!failTxMode) map.delete(id);
                    queueMicrotask(() => {
                      r.onsuccess?.();
                    });
                    return r;
                  },
                };
              },
            };
            queueMicrotask(() => {
              queueMicrotask(() => {
                if (failTxMode === 'error') tx.onerror?.();
                else if (failTxMode === 'abort') tx.onabort?.();
                else tx.oncomplete?.();
              });
            });
            return tx;
          },
          close() {},
        };
        req.result = db;
        if (needUpgrade) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };

  return {
    factory,
    slots: () => stores.get('slots') ?? new Map<string, Record<string, unknown>>(),
    setFailTxMode: (m: 'error' | 'abort' | 'throw' | null) => {
      failTxMode = m;
    },
    setFailNextPut: (v: boolean) => {
      failNextPut = v;
    },
    setFailOpen: (v: boolean) => {
      failOpen = v;
    },
    lastDurability: () => lastDurability,
  };
}

const sampleDoc = (name: string, n = 2) =>
  JSON.stringify({
    format: 'Free2dCad',
    schemaVersion: 4,
    document: { name, entities: Array.from({ length: n }, (_, i) => ({ id: `e${i}`, type: 'line' })), layers: [] },
  });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('P4 · Multi-window isolation, cloned sessionStorage, heartbeats and Web Locks', () => {
  it('detects cloned sessionStorage from window.open() or Duplicate Tab and assigns a fresh unique instanceId', () => {
    const local = new QuotaStore();
    const sessA = new QuotaStore();
    let winNameA = '';
    const idA = getOrCreateInstanceId(sessA, {
      localStore: local,
      windowName: winNameA,
      setWindowName: (n) => (winNameA = n),
      nowMs: 10_000,
    });
    expect(winNameA).toBe(`free2dcad:${idA}`);
    expect(sessA.getItem(INSTANCE_ID_SESSION_KEY)).toBe(idA);
    // Repeated call in the same realm & sessionStorage returns the same id.
    expect(getOrCreateInstanceId(sessA, { localStore: local, nowMs: 10_500 })).toBe(idA);

    // Window B opened via window.open() inherits cloned sessionStorage from another realm/expired heartbeat:
    // even when candidate is not in realmClaimedIds or liveMap, hasOpener=true with empty window.name MUST fork!
    const sessB = new QuotaStore();
    sessB.setItem(INSTANCE_ID_SESSION_KEY, 'inst_opener_other_realm');
    let winNameB = '';
    const idB = getOrCreateInstanceId(sessB, {
      localStore: local,
      hasOpener: true,
      windowName: winNameB,
      setWindowName: (n) => (winNameB = n),
      nowMs: 11_000,
    });
    expect(idB).not.toBe('inst_opener_other_realm');
    expect(idB).not.toBe(idA);
    expect(winNameB).toBe(`free2dcad:${idB}`);
    expect(sessB.getItem(INSTANCE_ID_SESSION_KEY)).toBe(idB);

    // Window C (Duplicate Tab): live id in localStorage, mismatched window.name -> must also fork a fresh id.
    const sessC = new QuotaStore();
    sessC.setItem(INSTANCE_ID_SESSION_KEY, 'inst_live_other');
    heartbeatInstance('inst_live_other', local, 11_000);
    const idC = getOrCreateInstanceId(sessC, {
      localStore: local,
      windowName: 'free2dcad:different_name',
      nowMs: 11_500,
    });
    expect(idC).not.toBe('inst_live_other');
    expect(idC).not.toBe(idA);
    expect(idC).not.toBe(idB);
  });

  it('reuses a non-live candidate after a tab reload when window.name matches, and rotates cleanly on collision', () => {
    const local = new QuotaStore();
    const sess = new QuotaStore();
    sess.setItem(INSTANCE_ID_SESSION_KEY, 'inst_reload_ok_1');
    const id = getOrCreateInstanceId(sess, {
      localStore: local,
      windowName: 'free2dcad:inst_reload_ok_1',
      nowMs: 20_000,
    });
    expect(id).toBe('inst_reload_ok_1');

    // Rotate on same-tick BroadcastChannel collision: writes new id to sessionStorage and heartbeats it.
    const rotated = rotateInstanceId(id, sess, local, 21_000);
    expect(rotated).not.toBe(id);
    expect(sess.getItem(INSTANCE_ID_SESSION_KEY)).toBe(rotated);
    expect(readLiveInstances(local, 21_500)[rotated]).toBe(21_000);
    // Subsequent getOrCreateInstanceId on the same sessionStorage returns the rotated id.
    expect(getOrCreateInstanceId(sess, { localStore: local, nowMs: 22_000 })).toBe(rotated);
  });

  it('prunes expired and far-future heartbeats and handles corrupt live maps safely', () => {
    const local = new QuotaStore();
    const now = 500_000;
    local.setItem(
      LIVE_INSTANCES_KEY,
      JSON.stringify({
        alive: now - 10_000,
        expired: now - LIVE_HEARTBEAT_TTL_MS - 1,
        futureSkew: now + 120_000,
        nanVal: 'not-a-number',
      }),
    );
    expect(readLiveInstances(local, now)).toEqual({ alive: now - 10_000 });

    unmarkLiveInstance('alive', local, now);
    expect(readLiveInstances(local, now)).toEqual({});

    // Corrupt JSON or array never throws.
    local.setItem(LIVE_INSTANCES_KEY, '{corrupt');
    expect(readLiveInstances(local, now)).toEqual({});
    local.setItem(LIVE_INSTANCES_KEY, '[1,2,3]');
    expect(readLiveInstances(local, now)).toEqual({});
    expect(readLiveInstances(null, now)).toEqual({});
  });

  it('acquires/releases exclusive Web Locks, queries held locks, and reconciles crashed instances while honoring the 2s boot grace period', async () => {
    const held = new Map<string, () => void>();
    vi.stubGlobal('navigator', {
      locks: {
        request: (name: string, _opts: unknown, cb: () => Promise<void>) => {
          const p = cb();
          held.set(name, () => held.delete(name));
          return p.finally(() => held.delete(name));
        },
        query: async () => ({
          held: [...held.keys()].map((name) => ({ name })),
        }),
      },
    });

    const releaseA = acquireInstanceWebLock('inst_lock_a');
    const releaseB = acquireInstanceWebLock('inst_lock_b');
    const liveIds = await queryWebLockLiveIds();
    expect(liveIds).toEqual(new Set(['inst_lock_a', 'inst_lock_b']));

    // Reconcile against localStorage heartbeats:
    const local = new QuotaStore();
    const now = 100_000;
    local.setItem(
      LIVE_INSTANCES_KEY,
      JSON.stringify({
        inst_own: now - 5000, // own window: never evicted
        inst_crashed: now - 5000, // > 2000 ms old and no Web Lock -> crashed!
        inst_booting: now - 1000, // <= 2000 ms old -> kept during 2 s boot grace period!
        inst_lock_a: now - 5000, // holds Web Lock -> stays live
      }),
    );
    // inst_lock_b holds a Web Lock even though it was missing from localStorage -> added back!
    reconcileLiveInstancesWithLocks(liveIds!, 'inst_own', local, now);
    const reconciled = readLiveInstances(local, now);
    expect(Object.keys(reconciled).sort()).toEqual(['inst_booting', 'inst_lock_a', 'inst_lock_b', 'inst_own']);

    // Releasing lock A drops it from held locks.
    releaseA();
    await Promise.resolve();
    expect(await queryWebLockLiveIds()).toEqual(new Set(['inst_lock_b']));
    releaseB();
    await Promise.resolve();
    expect(await queryWebLockLiveIds()).toEqual(new Set());
  });

  it('returns null from queryWebLockLiveIds when Web Locks API is absent or throws', async () => {
    vi.stubGlobal('navigator', {});
    expect(await queryWebLockLiveIds()).toBeNull();
    vi.stubGlobal('navigator', {
      locks: {
        query: async () => {
          throw new Error('blocked');
        },
      },
    });
    expect(await queryWebLockLiveIds()).toBeNull();
  });
});

describe('P2 + P5 + P6 · Full storage, transactional rollback, replaceSlotId, orphans and crash detach', () => {
  it('never evicts live siblings and rolls back ALL tentatively evicted slots (including cap trims) byte-for-byte on QuotaExceededError', () => {
    const store = new QuotaStore();
    const now = 100_000;
    // Live sibling window B
    heartbeatInstance('inst_live_b', store, now);
    writeInstanceAutosave('inst_live_b', 'LiveB', sampleDoc('LiveB', 2), store, now);
    // Own previous autosave
    writeInstanceAutosave('inst_self', 'SelfOld', sampleDoc('SelfOld', 1), store, now + 1);
    // 10 inactive crashed slots (> MAX_INACTIVE_AUTOSAVE_SLOTS = 8, so cap trim would drop 2)
    for (let i = 0; i < MAX_INACTIVE_AUTOSAVE_SLOTS + 2; i++) {
      store.setItem(instanceAutosaveKey(`dead_${i}`), sampleDoc(`Dead${i}`, 1));
    }
    const idx = [
      { id: 'inst_live_b', name: 'LiveB', updatedAt: now },
      { id: 'inst_self', name: 'SelfOld', updatedAt: now + 1 },
      ...Array.from({ length: MAX_INACTIVE_AUTOSAVE_SLOTS + 2 }, (_, i) => ({
        id: `dead_${i}`,
        name: `Dead${i}`,
        updatedAt: now - 1000 - i * 10,
      })),
    ];
    store.setItem(AUTOSAVE_INDEX_KEY, JSON.stringify(idx));
    // Plus an unindexed orphan and a legacy mirror
    store.setItem(instanceAutosaveKey('orphan_x'), sampleDoc('Orphan', 1));
    store.setItem(LEGACY_AUTOSAVE_KEY, sampleDoc('Legacy', 1));

    const before = store.snapshot();
    // Quota smaller than the oversized payload -> write MUST fail and restore EVERY evicted key byte-for-byte!
    store.quotaChars = JSON.stringify(before).length + 500;
    const hugePayload = 'X'.repeat(store.quotaChars + 100);
    const ok = writeInstanceAutosave('inst_self', 'Huge', hugePayload, store, now + 50, 'dead_0');
    expect(ok).toBe(false);
    expect(store.snapshot()).toEqual(before);
    // Live sibling is 100% untouched.
    expect(store.getItem(instanceAutosaveKey('inst_live_b'))).toBe(before[instanceAutosaveKey('inst_live_b')]);

    // Even when a new payload WOULD fit if a live sibling were evicted, writeInstanceAutosave MUST refuse rather than evict it!
    const tightStore = new QuotaStore();
    heartbeatInstance('inst_live_keep', tightStore, now);
    const livePayload = 'L'.repeat(400);
    expect(writeInstanceAutosave('inst_live_keep', 'LiveKeep', livePayload, tightStore, now)).toBe(true);
    tightStore.quotaChars = 650; // Fits new payload (350) ONLY if inst_live_keep (400) were illegally evicted.
    expect(writeInstanceAutosave('inst_other_win', 'Other', 'O'.repeat(350), tightStore, now + 10)).toBe(false);
    expect(tightStore.getItem(instanceAutosaveKey('inst_live_keep'))).toBe(livePayload);
    expect(tightStore.getItem(instanceAutosaveKey('inst_other_win'))).toBeNull();
  });

  it('evicts replaceSlotId FIRST under quota pressure, preserving unrelated inactive recovery copies, and restores non-replaced slots that still fit', () => {
    const store = new QuotaStore();
    const now = 200_000;
    const payloadA = 'A'.repeat(300);
    const payloadB = 'B'.repeat(300);
    const payloadOrphan = 'O'.repeat(120);
    store.setItem(instanceAutosaveKey('rec_source'), payloadA);
    store.setItem(instanceAutosaveKey('rec_keep'), payloadB);
    store.setItem(instanceAutosaveKey('rec_orphan'), payloadOrphan);
    store.setItem(LEGACY_AUTOSAVE_KEY, payloadA); // legacy mirror matching rec_source
    store.setItem(
      AUTOSAVE_INDEX_KEY,
      JSON.stringify([
        { id: 'rec_source', name: 'Source', updatedAt: now - 100 },
        { id: 'rec_keep', name: 'Keep', updatedAt: now - 200 },
      ]),
    );

    // Budget big enough for new payload (320) + rec_keep (300) + rec_orphan (120) + index/heartbeat,
    // NOT big enough to keep rec_source + legacy mirror alongside it.
    store.quotaChars = 1150;
    const newPayload = 'N'.repeat(320);
    const ok = writeInstanceAutosave('inst_new', 'Restored', newPayload, store, now, 'rec_source');
    expect(ok).toBe(true);
    expect(store.getItem(instanceAutosaveKey('inst_new'))).toBe(newPayload);
    // Source slot and its matching legacy mirror were evicted first.
    expect(store.getItem(instanceAutosaveKey('rec_source'))).toBeNull();
    expect(store.getItem(LEGACY_AUTOSAVE_KEY)).toBeNull();
    // Unrelated inactive recovery copy and orphan were preserved (or restored post-write).
    expect(store.getItem(instanceAutosaveKey('rec_keep'))).toBe(payloadB);
    expect(store.getItem(instanceAutosaveKey('rec_orphan'))).toBe(payloadOrphan);
  });

  it('rolls back cleanly when only the index write exceeds quota, and evicts oldest inactive slot when needed', () => {
    const store = new QuotaStore();
    const now = 300_000;
    store.setItem(instanceAutosaveKey('dead_old'), 'D'.repeat(250));
    store.setItem(instanceAutosaveKey('dead_new'), 'E'.repeat(250));
    store.setItem(
      AUTOSAVE_INDEX_KEY,
      JSON.stringify([
        { id: 'dead_new', name: 'Newer', updatedAt: now - 10 },
        { id: 'dead_old', name: 'Older', updatedAt: now - 500 },
      ]),
    );
    // Tight quota: payload fits only after evicting dead_old (oldest inactive), keeping dead_new.
    store.quotaChars = 750;
    const ok = writeInstanceAutosave('inst_cur', 'Current', 'C'.repeat(260), store, now);
    expect(ok).toBe(true);
    expect(store.getItem(instanceAutosaveKey('inst_cur'))).toBe('C'.repeat(260));
    expect(store.getItem(instanceAutosaveKey('dead_new'))).toBe('E'.repeat(250));
    expect(store.getItem(instanceAutosaveKey('dead_old'))).toBeNull();

    // If the index key itself always fails, writeInstanceAutosave rolls back the store completely.
    const store2 = new QuotaStore();
    store2.setItem(instanceAutosaveKey('inst_cur'), 'PREV');
    store2.setItem(AUTOSAVE_INDEX_KEY, JSON.stringify([{ id: 'inst_cur', name: 'Prev', updatedAt: 1 }]));
    const snap2 = store2.snapshot();
    store2.failKeyPattern = new RegExp(`^${AUTOSAVE_INDEX_KEY}$`);
    expect(writeInstanceAutosave('inst_cur', 'Next', 'NEXT', store2, now)).toBe(false);
    expect(store2.getItem(instanceAutosaveKey('inst_cur'))).toBe('PREV');
    expect(store2.snapshot()).toEqual(snap2);
  });

  it('detaches own autosave under tight quota (delete-then-write) and restores own key if writing recKey still fails', () => {
    const store = new QuotaStore();
    const raw = sampleDoc('Tight', 5);
    writeInstanceAutosave('inst_tight', 'Tight', raw, store, 1000);
    // Quota allows ONE copy + index/heartbeat, not two simultaneous copies during detach!
    const currentUsed = [...store.data.values()].reduce((s, v) => s + v.length, 0);
    store.quotaChars = currentUsed + 80;
    const recId = detachOwnAutosaveForRecovery('inst_tight', store, 2000);
    expect(recId).toMatch(/^rec_/);
    expect(store.getItem(instanceAutosaveKey('inst_tight'))).toBeNull();
    expect(store.getItem(instanceAutosaveKey(recId!))).toBe(raw);

    // If writing the detached rec_ key fails unconditionally, ownKey MUST be restored so work is not lost!
    const storeFail = new QuotaStore();
    writeInstanceAutosave('inst_keep', 'Keep', raw, storeFail, 1000);
    storeFail.failKeyPattern = new RegExp(`^${INSTANCE_AUTOSAVE_PREFIX}rec_`);
    expect(detachOwnAutosaveForRecovery('inst_keep', storeFail, 2000)).toBeNull();
    expect(storeFail.getItem(instanceAutosaveKey('inst_keep'))).toBe(raw);
  });

  it('lists unindexed orphan slots and legacy single-key fallback, excludes live siblings, and readBestAutosave prefers own -> newest crashed -> legacy', () => {
    const store = new QuotaStore();
    const now = 400_000;
    heartbeatInstance('inst_live_sibling', store, now);
    store.setItem(instanceAutosaveKey('inst_live_sibling'), sampleDoc('LiveSibling', 1));
    store.setItem(instanceAutosaveKey('orphan_crashed'), sampleDoc('OrphanDoc', 3));
    store.setItem(LEGACY_AUTOSAVE_KEY, sampleDoc('LegacyDoc', 4));

    // Corrupt index JSON does not block orphan or legacy recovery!
    store.setItem(AUTOSAVE_INDEX_KEY, '{not valid json');
    expect(readAutosaveIndex(store)).toEqual([]);

    const listed = listRecoverableAutosaves('inst_me', store, now);
    expect(listed.map((r) => r.id)).toEqual(['orphan_crashed', LEGACY_AUTOSAVE_KEY]);
    expect(listed[1].isLegacy).toBe(true);

    // readBestAutosave: without own slot returns newest recoverable; with own slot prefers own; never returns live sibling!
    expect(readBestAutosave('inst_me', store, now)).toEqual({
      raw: sampleDoc('OrphanDoc', 3),
      sourceInstanceId: 'orphan_crashed',
    });
    store.setItem(instanceAutosaveKey('inst_me'), sampleDoc('Mine', 2));
    expect(readBestAutosave('inst_me', store, now)).toEqual({
      raw: sampleDoc('Mine', 2),
      sourceInstanceId: 'inst_me',
    });

    // Deleting orphan leaves legacy fallback as best autosave (sourceInstanceId: null).
    deleteAutosaveSlot('inst_me', store);
    deleteAutosaveSlot('orphan_crashed', store);
    expect(readBestAutosave('inst_me', store, now)).toEqual({
      raw: sampleDoc('LegacyDoc', 4),
      sourceInstanceId: null,
    });
    // Deleting legacy slot leaves null (live sibling is still excluded!).
    deleteAutosaveSlot(LEGACY_AUTOSAVE_KEY, store);
    expect(readBestAutosave('inst_me', store, now)).toBeNull();
  });

  it('deleteAutosaveSlot also clears matching legacy mirror without touching an unrelated legacy copy', () => {
    const store = new QuotaStore();
    const sameRaw = sampleDoc('Same', 2);
    const otherRaw = sampleDoc('Other', 3);
    writeInstanceAutosave('slot_a', 'Same', sameRaw, store, 100);
    store.setItem(LEGACY_AUTOSAVE_KEY, sameRaw);
    deleteAutosaveSlot('slot_a', store, sameRaw);
    expect(store.getItem(LEGACY_AUTOSAVE_KEY)).toBeNull();

    writeInstanceAutosave('slot_b', 'Same', sameRaw, store, 100);
    store.setItem(LEGACY_AUTOSAVE_KEY, otherRaw);
    deleteAutosaveSlot('slot_b', store, sameRaw);
    expect(store.getItem(LEGACY_AUTOSAVE_KEY)).toBe(otherRaw);
  });

  it('rewriteRecoverySlot rolls back to previous payload when index update fails and handles legacy key directly', () => {
    const store = new QuotaStore();
    expect(rewriteRecoverySlot(LEGACY_AUTOSAVE_KEY, 'Leg', sampleDoc('Leg', 1), 100, store)).toBe(true);
    expect(store.getItem(LEGACY_AUTOSAVE_KEY)).toBe(sampleDoc('Leg', 1));

    const prevRaw = sampleDoc('Prev', 2);
    rewriteRecoverySlot('rec_slot', 'Prev', prevRaw, 500, store);
    store.failKeyPattern = new RegExp(`^${AUTOSAVE_INDEX_KEY}$`);
    expect(rewriteRecoverySlot('rec_slot', 'Next', sampleDoc('Next', 1), 500, store)).toBe(false);
    expect(store.getItem(instanceAutosaveKey('rec_slot'))).toBe(prevRaw);
  });

  it('sanitizeDrawingInfos filters untrusted inputs and caps/floors valid entries; isHeavyAutosaveDoc enforces thresholds', () => {
    expect(sanitizeDrawingInfos(null)).toBeUndefined();
    expect(sanitizeDrawingInfos([])).toBeUndefined();
    expect(sanitizeDrawingInfos([{ name: 'A', objects: -1 }])).toBeUndefined();
    expect(sanitizeDrawingInfos([{ name: 'A', objects: Number.NaN }])).toBeUndefined();
    expect(sanitizeDrawingInfos([{ name: 'A', fileName: 'A.dxf', objects: 3.9 }])).toEqual([
      { name: 'A', fileName: 'A.dxf', objects: 3 },
    ]);

    expect(isHeavyAutosaveDoc({ entities: new Array(4000), blocks: {} })).toBe(false);
    expect(isHeavyAutosaveDoc({ entities: new Array(4001), blocks: {} })).toBe(true);
    expect(isHeavyAutosaveDoc({ entities: [], blocks: { B1: { entities: new Array(12000) } } })).toBe(false);
    expect(isHeavyAutosaveDoc({ entities: [], blocks: { B1: { entities: new Array(12001) } } })).toBe(true);
  });
});

describe('P2 + P3 + P4 + P5 + P6 · Durable IndexedDB lifecycle (write, prune, detach, list, rewrite, delete, failures)', () => {
  it('writes with durability:"strict", prunes inactive slots past MAX_INACTIVE_AUTOSAVE_SLOTS while protecting live siblings, and lists newest first', async () => {
    const local = new QuotaStore();
    const idb = createFakeIndexedDb();
    vi.stubGlobal('window', { localStorage: local, sessionStorage: new QuotaStore() });
    vi.stubGlobal('indexedDB', idb.factory);

    const now = 500_000;
    heartbeatInstance('inst_live_sib', local, now);
    expect(await writeLargeAutosaveIdb('inst_live_sib', 'LiveSib', sampleDoc('LiveSib', 2), now)).toBe(true);
    expect(idb.lastDurability()).toBe('strict');

    // Seed MAX_INACTIVE_AUTOSAVE_SLOTS + 3 inactive slots
    for (let i = 0; i < MAX_INACTIVE_AUTOSAVE_SLOTS + 3; i++) {
      expect(
        await writeLargeAutosaveIdb(
          `rec_old_${i}`,
          { name: `Old${i}`, drawings: [{ name: `Old${i}`, objects: i + 1 }] },
          sampleDoc(`Old${i}`, i + 1),
          now - 10_000 + i * 100,
        ),
      ).toBe(true);
    }

    // Writing a new slot prunes oldest inactive slots down to MAX_INACTIVE_AUTOSAVE_SLOTS while NEVER deleting inst_live_sib.
    expect(await writeLargeAutosaveIdb('inst_writer', 'Writer', sampleDoc('Writer', 5), now)).toBe(true);
    expect(idb.slots().has('inst_live_sib')).toBe(true);
    expect(idb.slots().has('inst_writer')).toBe(true);
    const listed = await listLargeAutosavesIdb('inst_writer', now);
    expect(listed).toHaveLength(MAX_INACTIVE_AUTOSAVE_SLOTS);
    // Live sibling and current writer are excluded; newest inactive comes first.
    expect(listed.some((r) => r.id === 'inst_live_sib' || r.id === 'inst_writer')).toBe(false);
    expect(listed[0].updatedAt).toBeGreaterThan(listed[listed.length - 1].updatedAt);
    expect(listed[0].isIdb).toBe(true);
    expect(listed[0].bytes).toBeGreaterThan(0);
  });

  it('detaches own IndexedDB slot at boot into the shared targetId (so localStorage and IDB never list twice) and lists via listRecoveryCopies', async () => {
    const local = new QuotaStore();
    const idb = createFakeIndexedDb();
    vi.stubGlobal('window', { localStorage: local, sessionStorage: new QuotaStore() });
    vi.stubGlobal('indexedDB', idb.factory);

    const now = 600_000;
    const rawOld = sampleDoc('Plan', 2);
    const rawNew = sampleDoc('Plan', 6);
    // Both stores hold inst_crash (IDB is newer, simulating unflushed localStorage before crash)
    writeInstanceAutosave('inst_crash', { name: 'Plan', drawings: [{ name: 'Plan', objects: 2 }] }, rawOld, local, now - 5000);
    await writeLargeAutosaveIdb('inst_crash', { name: 'Plan', drawings: [{ name: 'Plan', objects: 6 }] }, rawNew, now);

    // Boot of same tab detaches both into the SAME recId
    const recId = detachOwnAutosaveForRecovery('inst_crash', local, now + 1000);
    expect(recId).toMatch(/^rec_/);
    expect(await detachOwnLargeAutosaveIdb('inst_crash', now + 1000, recId)).toBe(true);
    expect(idb.slots().has('inst_crash')).toBe(false);
    expect(idb.slots().has(recId!)).toBe(true);

    // Detaching when slot does not exist returns false.
    expect(await detachOwnLargeAutosaveIdb('inst_missing', now + 1000)).toBe(false);

    // listRecoveryCopies deduplicates by shared recId and picks the newer whole IDB copy (6 objects)!
    const copies = await listRecoveryCopies('inst_crash', now + 2000);
    expect(copies).toHaveLength(1);
    expect(copies[0].id).toBe(recId);
    expect(copies[0].isIdb).toBe(true);
    expect(copies[0].drawings).toEqual([{ name: 'Plan', objects: 6 }]);

    // Detaching without targetId creates a rec_idb_* slot.
    await writeLargeAutosaveIdb('inst_solo', 'Solo', sampleDoc('Solo', 1), now);
    expect(await detachOwnLargeAutosaveIdb('inst_solo', now + 3000)).toBe(true);
    expect([...idb.slots().keys()].some((k) => k.startsWith('rec_idb_'))).toBe(true);
  });

  it('writeRecoveryCopy, rewriteRecoveryCopy and deleteRecoveryCopy keep both stores consistent across success and IDB failure', async () => {
    const local = new QuotaStore();
    const idb = createFakeIndexedDb();
    vi.stubGlobal('window', { localStorage: local, sessionStorage: new QuotaStore() });
    vi.stubGlobal('indexedDB', idb.factory);

    const w = writeRecoveryCopy('slot_dual', { name: 'Dual', drawings: [{ name: 'Dual', objects: 3 }] }, sampleDoc('Dual', 3), {
      localStore: local,
      nowMs: 10_000,
    });
    expect(w.local).toBe(true);
    expect(await w.durable).toBe(true);
    expect(local.getItem(instanceAutosaveKey('slot_dual'))).not.toBeNull();
    expect(idb.slots().has('slot_dual')).toBe(true);

    // Partial restore/discard via rewriteRecoveryCopy: writes durable IDB first, then removes localStorage copy.
    expect(await rewriteRecoveryCopy('slot_dual', 'DualLeft', sampleDoc('DualLeft', 1), 10_000, local)).toBe(true);
    expect(local.getItem(instanceAutosaveKey('slot_dual'))).toBeNull();
    expect(idb.slots().get('slot_dual')?.name).toBe('DualLeft');

    // deleteRecoveryCopy removes the drawing from both stores; IndexedDB keeps only a content-free deletion tombstone
    // (eb44d5f0b), so an unflushed localStorage copy can never come back after a crash.
    await deleteRecoveryCopy('slot_dual', undefined, local);
    const left = idb.slots().get('slot_dual') as { raw?: unknown; name?: unknown; deletedAt?: number } | undefined;
    expect(left?.raw).toBeUndefined();
    expect(left?.name).toBeUndefined();
    expect(left === undefined || (left.deletedAt ?? 0) > 0).toBe(true);
    expect(local.getItem(instanceAutosaveKey('slot_dual'))).toBeNull();

    // When IDB transactions fail (error / abort / throw / open error), functions return false / [] cleanly without throwing.
    for (const mode of ['error', 'abort', 'throw'] as const) {
      idb.setFailTxMode(mode);
      expect(await writeLargeAutosaveIdb('slot_fail', 'Fail', sampleDoc('Fail', 1), 20_000)).toBe(false);
      expect(await detachOwnLargeAutosaveIdb('slot_fail', 20_000)).toBe(false);
      await expect(deleteLargeAutosaveIdb('slot_fail')).resolves.toBeUndefined();
    }
    idb.setFailTxMode(null);
    idb.setFailOpen(true);
    expect(await writeLargeAutosaveIdb('slot_fail2', 'F', '{}', 20_000)).toBe(false);
    expect(await listLargeAutosavesIdb('inst_x', 20_000)).toEqual([]);
    expect(await detachOwnLargeAutosaveIdb('slot_fail2', 20_000)).toBe(false);
    await expect(deleteLargeAutosaveIdb('slot_fail2')).resolves.toBeUndefined();
  });

  it('handles SaveTooLargeError, null prepare result, and write rejection in runLargeAutosaveIdbWrite', async () => {
    expect(
      await runLargeAutosaveIdbWrite('id_a', 'A', async () => {
        throw new SaveTooLargeError();
      }),
    ).toBe('too-large');
    expect(await runLargeAutosaveIdbWrite('id_b', 'B', async () => null)).toBe('failed');
    expect(
      await runLargeAutosaveIdbWrite(
        'id_c',
        'C',
        async () => '{}',
        async () => {
          throw new Error('disk error');
        },
      ),
    ).toBe('failed');
  });

  it('isWholeRecoveryCopy rejects truncated strings, invalid JSON, mismatched blob sizes, and caches results', async () => {
    const valid = sampleDoc('Whole', 2);
    expect(await isWholeRecoveryCopy({ id: 'w1', name: 'W', raw: valid, updatedAt: 1, chars: valid.length })).toBe(true);
    expect(await isWholeRecoveryCopy({ id: 'w1', name: 'W', raw: valid, updatedAt: 1, chars: valid.length })).toBe(true); // cached hit
    expect(await isWholeRecoveryCopy({ id: 'w2', name: 'W', raw: valid.slice(0, 10), updatedAt: 1, chars: valid.length })).toBe(false);
    expect(await isWholeRecoveryCopy({ id: 'w3', name: 'W', raw: '"just-a-string"', updatedAt: 1 })).toBe(false);
    const badBlob = new Blob(['{broken'], { type: 'application/json' });
    expect(await isWholeRecoveryCopy({ id: 'w4', name: 'W', raw: badBlob, updatedAt: 1, isIdb: true, bytes: badBlob.size })).toBe(false);

    // pickNewestWholeCopies chooses whole localStorage over corrupt newer IDB copy.
    const chosen = await pickNewestWholeCopies([
      { id: 'slot', name: 'S', raw: valid, updatedAt: 1000, chars: valid.length },
      { id: 'slot', name: 'S', raw: badBlob, updatedAt: 2000, isIdb: true, bytes: badBlob.size },
    ]);
    expect(chosen).toHaveLength(1);
    expect(chosen[0].isIdb).toBeFalsy();
  });

  it('releaseInstanceAutosave with alsoUnmarkLive removes both slot and live heartbeat', () => {
    const store = new QuotaStore();
    const now = 700_000;
    writeInstanceAutosave('inst_clean', 'Clean', sampleDoc('Clean', 1), store, now);
    expect(readLiveInstances(store, now)['inst_clean']).toBe(now);
    releaseInstanceAutosave('inst_clean', store, true, now + 10);
    expect(store.getItem(instanceAutosaveKey('inst_clean'))).toBeNull();
    expect(readAutosaveIndex(store)).toEqual([]);
    expect(readLiveInstances(store, now + 10)).toEqual({});
  });

  it('uses window.sessionStorage/window.localStorage/window.name defaults when no store arguments are passed, and supports replaceSlotId=LEGACY_AUTOSAVE_KEY', () => {
    const local = new QuotaStore();
    const sess = new QuotaStore();
    const fakeWin = { localStorage: local, sessionStorage: sess, name: '', opener: null };
    vi.stubGlobal('window', fakeWin);

    const id = getOrCreateInstanceId();
    expect(fakeWin.name).toBe(`free2dcad:${id}`);
    expect(sess.getItem(INSTANCE_ID_SESSION_KEY)).toBe(id);

    const rot = rotateInstanceId(id);
    expect(rot).not.toBe(id);
    expect(fakeWin.name).toBe(`free2dcad:${rot}`);

    // Quota pressure with replaceSlotId === LEGACY_AUTOSAVE_KEY evicts the legacy key first.
    local.setItem(LEGACY_AUTOSAVE_KEY, 'L'.repeat(300));
    local.setItem(instanceAutosaveKey('keep_other'), 'K'.repeat(200));
    local.setItem(AUTOSAVE_INDEX_KEY, JSON.stringify([{ id: 'keep_other', name: 'K', updatedAt: 1 }]));
    local.quotaChars = 700;
    expect(writeInstanceAutosave(rot, 'FromLegacy', 'M'.repeat(250), local, 5000, LEGACY_AUTOSAVE_KEY)).toBe(true);
    expect(local.getItem(LEGACY_AUTOSAVE_KEY)).toBeNull();
    expect(local.getItem(instanceAutosaveKey('keep_other'))).toBe('K'.repeat(200));
  });
});
