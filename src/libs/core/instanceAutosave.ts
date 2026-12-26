/**
 * Multi-instance / RDS-safe per-window autosave helpers.
 *
 * - Isolates every browser tab, opener-created window, duplicated tab, Edge `--app` window,
 *   and Tauri WebView2 window with a verified unique `instanceId` (detecting cloned
 *   `sessionStorage` from `window.open()` / Duplicate Tab via `window.name`, `window.opener`,
 *   in-realm `WeakMap` ownership, Web Locks API, `BroadcastChannel`, and `localStorage` heartbeats).
 * - Uses 3-minute heartbeat TTL (surviving Chromium's 60s hidden-tab timer throttling) combined
 *   with Web Locks (`navigator.locks`) for instant crash detection on quick restarts.
 * - Transactional quota reclamation: NEVER evicts active live siblings, and rolls back ALL
 *   tentatively evicted inactive slots if an oversized drawing still exceeds browser quota.
 * - Detaches any own-window crashed snapshot into an immutable recovery slot at boot so clean
 *   reloads, new edits, or explicit saves never destroy an unrecovered drawing.
 */

import { SaveTooLargeError } from './memoryGuard';

export const LEGACY_AUTOSAVE_KEY = 'free2dcad_autosave_v2';
export const INSTANCE_ID_SESSION_KEY = 'free2dcad_instance_id_v1';
export const AUTOSAVE_INDEX_KEY = 'free2dcad_autosave_index_v3';
export const LIVE_INSTANCES_KEY = 'free2dcad_autosave_live_v3';
export const CLEARED_AUTOSAVES_KEY = 'free2dcad_autosave_cleared_v1';
export const INSTANCE_AUTOSAVE_PREFIX = 'free2dcad_autosave_inst_';
export const WEB_LOCK_PREFIX = 'free2dcad_live_';
export const MAX_INACTIVE_AUTOSAVE_SLOTS = 8;
/** 3 minutes — safely 3x longer than Chromium's 1-minute throttled background timer clamp. */
export const LIVE_HEARTBEAT_TTL_MS = 180_000;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length?: number;
  key?: (index: number) => string | null;
}

/** One drawing inside a recovery copy, so the start card can list it without reading the copy (gendan-besked-01). */
export interface AutosaveDrawingInfo {
  name: string;
  fileName?: string;
  objects: number;
}

/** What a recovery copy is called: a plain name, or the name plus the drawings it holds. */
export type AutosaveLabel = string | { name: string; drawings: AutosaveDrawingInfo[] };

export interface AutosaveIndexEntry {
  id: string;
  name: string;
  updatedAt: number;
  drawings?: AutosaveDrawingInfo[];
  /** Length of the copy's text when it was written (gendan-varig-kopi-01): a copy of another length is not whole. */
  chars?: number;
}

/** Valid drawing infos from stored (untrusted) data, or undefined. */
export function sanitizeDrawingInfos(value: unknown): AutosaveDrawingInfo[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > 500) return undefined;
  const out: AutosaveDrawingInfo[] = [];
  for (const v of value) {
    if (!v || typeof v !== 'object') return undefined;
    const { name, fileName, objects } = v as Record<string, unknown>;
    if (typeof name !== 'string' || typeof objects !== 'number' || !Number.isFinite(objects) || objects < 0) return undefined;
    out.push({ name: name.slice(0, 255), objects: Math.floor(objects), ...(typeof fileName === 'string' && fileName ? { fileName: fileName.slice(0, 255) } : {}) });
  }
  return out;
}

function labelParts(label: AutosaveLabel): { name: string; drawings?: AutosaveDrawingInfo[] } {
  if (typeof label === 'string') return { name: label };
  const drawings = sanitizeDrawingInfos(label.drawings);
  return drawings ? { name: label.name, drawings } : { name: label.name };
}

export interface RecoverableAutosave {
  id: string;
  name: string;
  raw: string;
  updatedAt: number;
  isLegacy?: boolean;
  isIdb?: boolean;
  drawings?: AutosaveDrawingInfo[];
  /** Text length recorded when written (localStorage copies; absent on copies from beta.38 and older). */
  chars?: number;
  /** Byte size recorded when written (IndexedDB copies; absent on copies from beta.38 and older). */
  bytes?: number;
}

/** A heavy-drawing autosave in IndexedDB: its JSON stays in a Blob until the user restores it. */
export interface RecoverableIdbAutosave extends Omit<RecoverableAutosave, 'raw' | 'isIdb'> {
  raw: string | Blob;
  isIdb: true;
}

export type AnyRecoverableAutosave = RecoverableAutosave | RecoverableIdbAutosave;

export interface InstanceIdOptions {
  localStore?: StorageLike | null;
  hasOpener?: boolean;
  windowName?: string;
  setWindowName?: (name: string) => void;
  nowMs?: number;
}

const WINDOW_NAME_PREFIX = 'free2dcad:';

const realmStoreToId = new WeakMap<StorageLike, string>();
const realmClaimedIds = new Set<string>();

function safeLocalStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function safeSessionStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' && window.sessionStorage ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function generateFreshInstanceId(): string {
  const randA = Math.random().toString(36).slice(2, 10);
  const randB = Math.random().toString(36).slice(2, 6);
  return `inst_${Date.now().toString(36)}_${randA}${randB}`;
}

export function instanceAutosaveKey(instanceId: string): string {
  return `${INSTANCE_AUTOSAVE_PREFIX}${instanceId}`;
}

const CLEARED_AUTOSAVE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_CLEARED_AUTOSAVE_ENTRIES = 64;
const lastWrittenAtByInstance = new Map<string, number>();

function readClearedAutosavesMap(localStore?: StorageLike | null, pruneBeforeMs?: number): Record<string, number> {
  const store = localStore === undefined ? safeLocalStorage() : localStore;
  if (!store) return {};
  try {
    const raw = store.getItem(CLEARED_AUTOSAVES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0 && (pruneBeforeMs === undefined || v >= pruneBeforeMs)) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function writeClearedAutosavesMap(store: StorageLike, map: Record<string, number>): void {
  try {
    const entries = Object.entries(map)
      .sort((a, b) => b[1] - a[1])
      .slice(0, MAX_CLEARED_AUTOSAVE_ENTRIES);
    if (entries.length === 0) store.removeItem(CLEARED_AUTOSAVES_KEY);
    else store.setItem(CLEARED_AUTOSAVES_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Best-effort small map; never fail a clear when storage is blocked or full.
  }
}

/**
 * Synchronously records that `instanceId`'s recovery copy was cleanly cleared at `nowMs` (e.g. Undo/Redo back to
 * the saved file, Save all clean, or Discard & Close). If the page reloads or closes before the async IndexedDB
 * delete finishes, the next boot sees `record.updatedAt <= clearedAt` and deletes that stale record instead of
 * offering undone work. Any later write for `instanceId` removes the marker and uses a timestamp strictly greater
 * than `clearedAt`, so a crash after Redo can never lose work even if localStorage did not flush to disk.
 */
export function markInstanceAutosaveCleared(
  instanceId: string,
  localStore?: StorageLike | null,
  nowMs = Date.now(),
): void {
  if (!instanceId || instanceId.startsWith('rec_') || instanceId === LEGACY_AUTOSAVE_KEY) return;
  const store = localStore === undefined ? safeLocalStorage() : localStore;
  if (!store) return;
  const map = readClearedAutosavesMap(store, nowMs - CLEARED_AUTOSAVE_TTL_MS);
  const floor = Math.max(nowMs, lastWrittenAtByInstance.get(instanceId) ?? 0, map[instanceId] ?? 0);
  map[instanceId] = floor;
  writeClearedAutosavesMap(store, map);
}

/** Removes any clean-clear marker for `instanceId` (called whenever a new unsaved copy is written). */
export function clearInstanceAutosaveMarker(instanceId: string, localStore?: StorageLike | null): void {
  const store = localStore === undefined ? safeLocalStorage() : localStore;
  if (!store) return;
  const map = readClearedAutosavesMap(store);
  if (instanceId in map) {
    delete map[instanceId];
    writeClearedAutosavesMap(store, map);
  }
}

/** Timestamp at which `instanceId` was cleanly cleared, or null if not cleared. */
export function readClearedAutosaveAt(instanceId: string, localStore?: StorageLike | null): number | null {
  if (!instanceId || instanceId.startsWith('rec_') || instanceId === LEGACY_AUTOSAVE_KEY) return null;
  const map = readClearedAutosavesMap(localStore);
  const ts = map[instanceId];
  return typeof ts === 'number' && Number.isFinite(ts) ? ts : null;
}

/** True when a stored IndexedDB record for `slotId` at `updatedAt` was already cleanly cleared. */
export function isAutosaveClearedForRecord(
  slotId: string,
  updatedAt: number,
  localStore?: StorageLike | null,
): boolean {
  const clearedAt = readClearedAutosaveAt(slotId, localStore);
  return clearedAt !== null && updatedAt <= clearedAt;
}

/** Computes a write timestamp strictly above any prior clean-clear marker for `instanceId`. */
function monotonicAutosaveNow(instanceId: string, nowMs: number, localStore?: StorageLike | null): number {
  const clearedAt = readClearedAutosaveAt(instanceId, localStore);
  const effective = clearedAt !== null ? Math.max(nowMs, clearedAt + 1) : nowMs;
  const prev = lastWrittenAtByInstance.get(instanceId) ?? 0;
  const next = Math.max(effective, prev);
  lastWrittenAtByInstance.set(instanceId, next);
  return next;
}

export function readLiveInstances(
  localStore?: StorageLike | null,
  nowMs = Date.now(),
): Record<string, number> {
  const store = localStore === undefined ? safeLocalStorage() : localStore;
  if (!store) return {};
  try {
    const raw = store.getItem(LIVE_INSTANCES_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const active: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'number' && Number.isFinite(v) && nowMs - v < LIVE_HEARTBEAT_TTL_MS && v <= nowMs + 60_000) {
        active[k] = v;
      }
    }
    return active;
  } catch {
    return {};
  }
}

export function heartbeatInstance(
  instanceId: string,
  localStore?: StorageLike | null,
  nowMs = Date.now(),
): void {
  const store = localStore === undefined ? safeLocalStorage() : localStore;
  if (!store) return;
  try {
    const active = readLiveInstances(store, nowMs);
    active[instanceId] = nowMs;
    store.setItem(LIVE_INSTANCES_KEY, JSON.stringify(active));
  } catch {
    // ignore storage errors on tiny heartbeat map
  }
}

export function unmarkLiveInstance(
  instanceId: string,
  localStore?: StorageLike | null,
  nowMs = Date.now(),
): void {
  const store = localStore === undefined ? safeLocalStorage() : localStore;
  if (!store) return;
  try {
    const active = readLiveInstances(store, nowMs);
    if (instanceId in active) {
      delete active[instanceId];
      store.setItem(LIVE_INSTANCES_KEY, JSON.stringify(active));
    }
  } catch {
    // ignore
  }
}

/**
 * Acquire an exclusive Web Lock for this live window (automatically released by the browser
 * the instant the process crashes or closes — never throttled when a tab is hidden/minimized!).
 */
export function acquireInstanceWebLock(instanceId: string): () => void {
  let releaseLock: (() => void) | null = null;
  let releasedEarly = false;
  try {
    const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
    if (locks?.request) {
      void locks
        .request(`${WEB_LOCK_PREFIX}${instanceId}`, { mode: 'exclusive' }, () => {
          if (releasedEarly) return Promise.resolve();
          return new Promise<void>((resolve) => {
            releaseLock = resolve;
          });
        })
        .catch(() => undefined);
    }
  } catch {
    // Web Locks unavailable in non-secure / Node environments
  }
  return () => {
    releasedEarly = true;
    if (releaseLock) {
      releaseLock();
      releaseLock = null;
    }
  };
}

/** Query currently held Free2dCad Web Lock instance IDs (returns null if Web Locks API is unavailable). */
export async function queryWebLockLiveIds(): Promise<Set<string> | null> {
  try {
    const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
    if (!locks?.query) return null;
    const state = await locks.query();
    const ids = new Set<string>();
    for (const item of state.held ?? []) {
      if (item.name && item.name.startsWith(WEB_LOCK_PREFIX)) {
        ids.add(item.name.slice(WEB_LOCK_PREFIX.length));
      }
    }
    return ids;
  } catch {
    return null;
  }
}

/**
 * Reconcile the `localStorage` heartbeat map against ground-truth Web Locks so a hard-crashed
 * window's slot becomes immediately recoverable without waiting for the 3-minute heartbeat TTL.
 */
export function reconcileLiveInstancesWithLocks(
  heldLockIds: ReadonlySet<string>,
  ownInstanceId: string,
  localStore?: StorageLike | null,
  nowMs = Date.now(),
): void {
  const store = localStore === undefined ? safeLocalStorage() : localStore;
  if (!store) return;
  try {
    const active = readLiveInstances(store, nowMs);
    let changed = false;
    for (const [id, ts] of Object.entries(active)) {
      if (id === ownInstanceId) continue;
      // Give brand-new booting tabs a 2s grace period to acquire their Web Lock; after that, missing lock => crashed!
      if (!heldLockIds.has(id) && nowMs - ts > 2000) {
        delete active[id];
        changed = true;
      }
    }
    for (const id of heldLockIds) {
      if (!(id in active)) {
        active[id] = nowMs;
        changed = true;
      }
    }
    if (changed) {
      store.setItem(LIVE_INSTANCES_KEY, JSON.stringify(active));
    }
  } catch {
    // ignore
  }
}

/**
 * Obtain or allocate a globally unique `instanceId` for the current window.
 * Detects and breaks `sessionStorage` cloning caused by `window.open()` or browser Duplicate Tab.
 */
export function getOrCreateInstanceId(
  sessionStore?: StorageLike | null,
  opts?: InstanceIdOptions,
): string {
  const sess = sessionStore === undefined ? safeSessionStorage() : sessionStore;
  const local = opts?.localStore === undefined ? safeLocalStorage() : opts.localStore;
  const nowMs = opts?.nowMs ?? Date.now();

  if (sess) {
    const realmOwned = realmStoreToId.get(sess);
    if (realmOwned) {
      heartbeatInstance(realmOwned, local, nowMs);
      return realmOwned;
    }
  }

  const isOwnBrowserWindow =
    typeof window !== 'undefined' &&
    (sessionStore === undefined || (safeSessionStorage() !== null && sess === safeSessionStorage()));
  const hasOpener = opts?.hasOpener ?? (isOwnBrowserWindow ? Boolean(window.opener) : false);
  const winName = opts?.windowName ?? (isOwnBrowserWindow ? window.name || '' : '');
  const setWinName =
    opts?.setWindowName ??
    (isOwnBrowserWindow
      ? (v: string) => {
          try {
            window.name = v;
          } catch {
            // ignore
          }
        }
      : undefined);

  let candidate: string | null = null;
  if (sess) {
    try {
      const raw = sess.getItem(INSTANCE_ID_SESSION_KEY);
      if (raw && /^[a-zA-Z0-9_-]{4,64}$/.test(raw)) {
        candidate = raw;
      }
    } catch {
      // ignore
    }
  }

  const liveMap = readLiveInstances(local, nowMs);
  let canReuse = Boolean(candidate);
  if (candidate) {
    const expectedWinName = `${WINDOW_NAME_PREFIX}${candidate}`;
    const matchesWindowName = winName === expectedWinName;
    if (realmClaimedIds.has(candidate)) canReuse = false;
    if (hasOpener && !matchesWindowName) canReuse = false;
    if (candidate in liveMap && !matchesWindowName) canReuse = false;
    if (winName.startsWith(WINDOW_NAME_PREFIX) && !matchesWindowName) canReuse = false;
  }

  let finalId = canReuse && candidate ? candidate : generateFreshInstanceId();
  while (realmClaimedIds.has(finalId) || (finalId in liveMap && finalId !== candidate)) {
    finalId = generateFreshInstanceId();
  }

  if (sess) {
    realmStoreToId.set(sess, finalId);
    try {
      sess.setItem(INSTANCE_ID_SESSION_KEY, finalId);
    } catch {
      // ignore
    }
  }
  realmClaimedIds.add(finalId);
  if (setWinName) {
    setWinName(`${WINDOW_NAME_PREFIX}${finalId}`);
  }
  heartbeatInstance(finalId, local, nowMs);
  return finalId;
}

/** Reassign this window to a brand-new `instanceId` (e.g. if BroadcastChannel detects a same-tick collision). */
export function rotateInstanceId(
  oldId: string,
  sessionStore?: StorageLike | null,
  localStore?: StorageLike | null,
  nowMs = Date.now(),
): string {
  const sess = sessionStore === undefined ? safeSessionStorage() : sessionStore;
  const local = localStore === undefined ? safeLocalStorage() : localStore;
  const nextId = generateFreshInstanceId();
  if (sess) {
    realmStoreToId.set(sess, nextId);
    try {
      sess.setItem(INSTANCE_ID_SESSION_KEY, nextId);
    } catch {
      // ignore
    }
  }
  realmClaimedIds.add(nextId);
  if (typeof window !== 'undefined' && (sessionStore === undefined || sess === safeSessionStorage())) {
    try {
      window.name = `${WINDOW_NAME_PREFIX}${nextId}`;
    } catch {
      // ignore
    }
  }
  void oldId;
  heartbeatInstance(nextId, local, nowMs);
  return nextId;
}

/**
 * Detach any pre-existing autosave left under `instanceId` (e.g., from a dirty reload or crash of this
 * same tab) into an independent non-live recovery slot `rec_...` at boot, so subsequent clean reloads,
 * explicit saves, or new edits in this window NEVER delete or overwrite the unrecovered snapshot!
 */
export function detachOwnAutosaveForRecovery(
  instanceId: string,
  localStore?: StorageLike | null,
  nowMs = Date.now(),
): string | null {
  const store = localStore === undefined ? safeLocalStorage() : localStore;
  if (!store) return null;
  const ownKey = instanceAutosaveKey(instanceId);
  let ownRaw: string | null = null;
  try {
    ownRaw = store.getItem(ownKey);
  } catch {
    return null;
  }
  if (!ownRaw) return null;

  const index = readAutosaveIndex(store);
  const ownEntry = index.find((e) => e.id === instanceId);
  const recId = `rec_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const recKey = instanceAutosaveKey(recId);
  try {
    // Delete old key first if tight on quota, or write new key first when space allows:
    let moved = false;
    try {
      store.setItem(recKey, ownRaw);
      store.removeItem(ownKey);
      moved = true;
    } catch {
      // Tight quota: remove ownKey, write recKey (restoring ownKey on failure)
      store.removeItem(ownKey);
      try {
        store.setItem(recKey, ownRaw);
        moved = true;
      } catch {
        try {
          store.setItem(ownKey, ownRaw);
        } catch {
          // ignore
        }
      }
    }
    if (!moved) return null;
    const nextIndex: AutosaveIndexEntry[] = [
      {
        id: recId,
        name: ownEntry?.name ?? 'Autosave_Restored',
        updatedAt: ownEntry?.updatedAt ?? nowMs,
        ...(ownEntry?.drawings ? { drawings: ownEntry.drawings } : {}),
        ...(ownEntry?.chars !== undefined ? { chars: ownEntry.chars } : {}),
      },
      ...index.filter((e) => e.id !== instanceId),
    ];
    safeWriteIndex(store, nextIndex);
    return recId;
  } catch {
    return null;
  }
}

export function readAutosaveIndex(localStore?: StorageLike | null): AutosaveIndexEntry[] {
  const store = localStore === undefined ? safeLocalStorage() : localStore;
  if (!store) return [];
  try {
    const raw = store.getItem(AUTOSAVE_INDEX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (e): e is AutosaveIndexEntry =>
          Boolean(e && typeof e.id === 'string' && typeof e.name === 'string' && typeof e.updatedAt === 'number'),
      )
      .map((e) => {
        const drawings = sanitizeDrawingInfos(e.drawings);
        const chars = typeof e.chars === 'number' && Number.isFinite(e.chars) && e.chars >= 0 ? e.chars : undefined;
        return { id: e.id, name: e.name, updatedAt: e.updatedAt, ...(drawings ? { drawings } : {}), ...(chars !== undefined ? { chars } : {}) };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

function enumeratePrefixedKeys(store: StorageLike): string[] {
  const out: string[] = [];
  if (typeof store.length === 'number' && typeof store.key === 'function') {
    for (let i = 0; i < store.length; i++) {
      try {
        const k = store.key(i);
        if (k && k.startsWith(INSTANCE_AUTOSAVE_PREFIX)) out.push(k);
      } catch {
        // ignore
      }
    }
  }
  return out;
}

function safeWriteIndex(store: StorageLike, entries: AutosaveIndexEntry[]): boolean {
  try {
    store.setItem(AUTOSAVE_INDEX_KEY, JSON.stringify(entries));
    return true;
  } catch {
    return false;
  }
}

/**
 * Persist an autosave payload into this instance's isolated slot with TRANSACTIONAL quota protection:
 * - NEVER evicts active live siblings.
 * - Tracks EVERY eviction (including inactive-slot cap trimming and `replaceSlotId`) in rollback backups
 *   BEFORE deleting anything, so if the write fails `QuotaExceededError`, ALL evicted slots & the
 *   original index are restored byte-for-byte!
 * - When `replaceSlotId` is provided (e.g. during Restore Autosave), evicts that source slot FIRST on
 *   quota pressure so unrelated crash-recovery drawings are preserved.
 * - After a successful write, restores any tentatively evicted non-replaced inactive slots that still fit!
 */
export function writeInstanceAutosave(
  instanceId: string,
  docName: AutosaveLabel,
  serialized: string,
  localStore?: StorageLike | null,
  nowMs = Date.now(),
  replaceSlotId?: string | null,
): boolean {
  const store = localStore === undefined ? safeLocalStorage() : localStore;
  if (!store) return false;
  const effectiveNow = monotonicAutosaveNow(instanceId, nowMs, store);
  bumpAutosaveGeneration(instanceId);

  const liveMap = readLiveInstances(store, effectiveNow);
  liveMap[instanceId] = effectiveNow;

  const origIndexRaw = (() => {
    try {
      return store.getItem(AUTOSAVE_INDEX_KEY);
    } catch {
      return null;
    }
  })();
  const key = instanceAutosaveKey(instanceId);
  const origOwnRaw = (() => {
    try {
      return store.getItem(key);
    } catch {
      return null;
    }
  })();

  let others = readAutosaveIndex(store).filter((e) => e.id !== instanceId);

  // Track EVERY item evicted (including cap trims!) so rollback restores the store byte-for-byte on failure!
  const evictedBackups: Array<{ key: string; value: string; entry?: AutosaveIndexEntry; capped?: boolean; replaced?: boolean }> = [];
  const rollback = () => {
    try {
      if (origOwnRaw !== null) store.setItem(key, origOwnRaw);
      else store.removeItem(key);
    } catch {
      try {
        store.removeItem(key);
      } catch {
        // ignore
      }
    }
    for (let i = evictedBackups.length - 1; i >= 0; i--) {
      try {
        store.setItem(evictedBackups[i].key, evictedBackups[i].value);
      } catch {
        // ignore
      }
    }
    try {
      if (origIndexRaw !== null) store.setItem(AUTOSAVE_INDEX_KEY, origIndexRaw);
      else store.removeItem(AUTOSAVE_INDEX_KEY);
    } catch {
      // ignore
    }
  };

  const evictKeyWithBackup = (k: string, entry?: AutosaveIndexEntry, capped = false, replaced = false): string | null => {
    try {
      const val = store.getItem(k);
      if (val === null) return null;
      evictedBackups.push({ key: k, value: val, entry, capped, replaced });
      store.removeItem(k);
      return val;
    } catch {
      return null;
    }
  };

  // Never allow `replaceSlotId` to evict a live sibling (even if a stale recovery queue passed its ID)!
  const safeReplaceId =
    replaceSlotId && replaceSlotId !== instanceId && !(replaceSlotId in liveMap) ? replaceSlotId : null;

  // Enforce cap strictly on INACTIVE slots (excluding `safeReplaceId` which Restore is replacing anyway)
  // — THROUGH evictKeyWithBackup so a failed write rolls them back!
  const activeOthers = others.filter((e) => e.id in liveMap);
  const replacedOther = safeReplaceId ? others.filter((e) => !(e.id in liveMap) && e.id === safeReplaceId) : [];
  const inactiveOthers = others.filter((e) => !(e.id in liveMap) && e.id !== safeReplaceId);
  if (inactiveOthers.length > MAX_INACTIVE_AUTOSAVE_SLOTS) {
    const toDrop = inactiveOthers.slice(MAX_INACTIVE_AUTOSAVE_SLOTS);
    for (const old of toDrop) {
      evictKeyWithBackup(instanceAutosaveKey(old.id), old, true);
    }
    others = [...activeOthers, ...replacedOther, ...inactiveOthers.slice(0, MAX_INACTIVE_AUTOSAVE_SLOTS)].sort(
      (a, b) => b.updatedAt - a.updatedAt,
    );
  }

  const pickOldestInactiveIndex = (list: AutosaveIndexEntry[]): number => {
    for (let i = list.length - 1; i >= 0; i--) {
      if (!(list[i].id in liveMap)) return i;
    }
    return -1; // NEVER evict active live siblings!
  };

  let evictedReplaceSlot = false;
  const tryEvictReplaceSlot = (list: AutosaveIndexEntry[]): boolean => {
    if (evictedReplaceSlot || !safeReplaceId) return false;
    evictedReplaceSlot = true;
    let freedReplace = false;
    if (safeReplaceId === LEGACY_AUTOSAVE_KEY) {
      if (evictKeyWithBackup(LEGACY_AUTOSAVE_KEY, undefined, false, true) !== null) freedReplace = true;
    } else {
      const rIdx = list.findIndex((e) => e.id === safeReplaceId);
      const rEntry = rIdx >= 0 ? list.splice(rIdx, 1)[0] : undefined;
      const evictedRaw = evictKeyWithBackup(instanceAutosaveKey(safeReplaceId), rEntry, false, true);
      if (evictedRaw !== null) {
        freedReplace = true;
        try {
          if (store.getItem(LEGACY_AUTOSAVE_KEY) === evictedRaw) {
            evictKeyWithBackup(LEGACY_AUTOSAVE_KEY, undefined, false, true);
          }
        } catch {
          // ignore
        }
      }
    }
    return freedReplace;
  };

  // Enumerate unindexed non-live orphan keys + legacy key once, then evict ONE AT A TIME on demand
  // so small quota deficits don't wipe unrelated unindexed/legacy recovery copies!
  let unindexedQueue: string[] | null = null;
  const tryEvictNextOrphanOrLegacy = (list: AutosaveIndexEntry[]): boolean => {
    if (unindexedQueue === null) {
      const idxSet = new Set(list.map((e) => e.id));
      unindexedQueue = [];
      for (const k of enumeratePrefixedKeys(store)) {
        const id = k.slice(INSTANCE_AUTOSAVE_PREFIX.length);
        if (id !== instanceId && !idxSet.has(id) && !(id in liveMap)) {
          unindexedQueue.push(k);
        }
      }
      if (store.getItem(LEGACY_AUTOSAVE_KEY) !== null) {
        unindexedQueue.push(LEGACY_AUTOSAVE_KEY);
      }
    }
    while (unindexedQueue.length > 0) {
      const nextKey = unindexedQueue.shift()!;
      if (evictKeyWithBackup(nextKey) !== null) return true;
    }
    return false;
  };

  let wrotePayload = false;
  while (!wrotePayload) {
    try {
      store.setItem(key, serialized);
      wrotePayload = true;
    } catch {
      // 1. Prefer evicting the non-live source slot being replaced by Restore Autosave FIRST!
      if (tryEvictReplaceSlot(others)) continue;
      // 2. Evict unindexed non-live orphan keys / legacy mirror one at a time
      if (tryEvictNextOrphanOrLegacy(others)) continue;
      // 3. Evict oldest inactive slot (never active live siblings)
      const victimIdx = pickOldestInactiveIndex(others);
      if (victimIdx < 0) {
        // Cannot fit without destroying live siblings (or drawing itself exceeds entire quota) -> ROLL BACK cleanly!
        rollback();
        return false;
      }
      const [victim] = others.splice(victimIdx, 1);
      evictKeyWithBackup(instanceAutosaveKey(victim.id), victim);
    }
  }

  let nextIndex: AutosaveIndexEntry[] = [{ id: instanceId, ...labelParts(docName), updatedAt: effectiveNow, chars: serialized.length }, ...others];
  while (!safeWriteIndex(store, nextIndex)) {
    const tailOthers = nextIndex.slice(1);
    // Also prefer evicting `safeReplaceId` FIRST when only the index write exceeds quota!
    if (tryEvictReplaceSlot(tailOthers)) {
      nextIndex = [nextIndex[0], ...tailOthers];
      continue;
    }
    if (tryEvictNextOrphanOrLegacy(tailOthers)) {
      continue;
    }
    const victimIdx = pickOldestInactiveIndex(tailOthers);
    if (victimIdx < 0) {
      rollback();
      return false;
    }
    const [victim] = tailOthers.splice(victimIdx, 1);
    evictKeyWithBackup(instanceAutosaveKey(victim.id), victim);
    nextIndex = [nextIndex[0], ...tailOthers];
  }

  // Post-write best-effort restore: put back any non-replaced, non-capped evicted slots (indexed, orphan, or legacy) that STILL fit!
  const replacedKey = safeReplaceId
    ? safeReplaceId === LEGACY_AUTOSAVE_KEY
      ? LEGACY_AUTOSAVE_KEY
      : instanceAutosaveKey(safeReplaceId)
    : null;
  const restorableIndexed = evictedBackups
    .filter((b) => b.entry && !b.capped && b.entry.id !== safeReplaceId && b.entry.id !== instanceId)
    .sort((a, b) => (b.entry?.updatedAt ?? 0) - (a.entry?.updatedAt ?? 0));
  for (const b of restorableIndexed) {
    const inactiveCount = nextIndex.slice(1).filter((e) => !(e.id in liveMap)).length;
    if (inactiveCount >= MAX_INACTIVE_AUTOSAVE_SLOTS) break;
    try {
      store.setItem(b.key, b.value);
      const candidateIndex = [nextIndex[0], ...[...nextIndex.slice(1), b.entry!].sort((x, y) => y.updatedAt - x.updatedAt)];
      if (safeWriteIndex(store, candidateIndex)) {
        nextIndex = candidateIndex;
      } else {
        store.removeItem(b.key);
      }
    } catch {
      try {
        store.removeItem(b.key);
      } catch {
        // ignore
      }
    }
  }
  // Also restore any evicted non-replaced unindexed orphan or legacy keys that still fit!
  const restorableUnindexed = evictedBackups.filter(
    (b) => !b.entry && !b.capped && !b.replaced && b.key !== replacedKey && b.key !== key,
  );
  for (const b of restorableUnindexed) {
    try {
      store.setItem(b.key, b.value);
    } catch {
      // doesn't fit — leave evicted
    }
  }

  clearInstanceAutosaveMarker(instanceId, store);
  heartbeatInstance(instanceId, store, effectiveNow);
  return true;
}

/** Release this instance's autosave slot (e.g., on explicit Save or clean window close). */
export function releaseInstanceAutosave(
  instanceId: string,
  localStore?: StorageLike | null,
  alsoUnmarkLive = false,
  nowMs = Date.now(),
): void {
  const store = localStore === undefined ? safeLocalStorage() : localStore;
  if (!store) return;
  bumpAutosaveGeneration(instanceId);
  try {
    store.removeItem(instanceAutosaveKey(instanceId));
  } catch {
    // ignore
  }
  const remaining = readAutosaveIndex(store).filter((e) => e.id !== instanceId);
  safeWriteIndex(store, remaining);
  if (alsoUnmarkLive) {
    unmarkLiveInstance(instanceId, store, nowMs);
  }
}

/**
 * Replace the content of a non-live recovery slot, keeping its time: after the user restored or discarded some of
 * its drawings, the rest stay recoverable. Never marks the slot live. On failure the slot is left as it was.
 */
export function rewriteRecoverySlot(
  slotId: string,
  label: AutosaveLabel,
  raw: string,
  updatedAt: number,
  localStore?: StorageLike | null,
): boolean {
  const store = localStore === undefined ? safeLocalStorage() : localStore;
  if (!store) return false;
  const key = slotId === LEGACY_AUTOSAVE_KEY ? LEGACY_AUTOSAVE_KEY : instanceAutosaveKey(slotId);
  let prev: string | null = null;
  try {
    prev = store.getItem(key);
    store.setItem(key, raw);
  } catch {
    return false;
  }
  bumpAutosaveGeneration(slotId);
  if (slotId === LEGACY_AUTOSAVE_KEY) return true;
  const next = [...readAutosaveIndex(store).filter((e) => e.id !== slotId), { id: slotId, ...labelParts(label), updatedAt, chars: raw.length }].sort(
    (a, b) => b.updatedAt - a.updatedAt,
  );
  if (safeWriteIndex(store, next)) return true;
  try {
    if (prev !== null) store.setItem(key, prev);
  } catch {
    // keep the new content rather than nothing
  }
  return prev === null;
}

/** Remove a consumed recovery slot (either an instance slot or the legacy single-key slot). */
export function deleteAutosaveSlot(
  slotId: string,
  localStore?: StorageLike | null,
  alsoClearMatchingLegacyRaw?: string,
): void {
  const store = localStore === undefined ? safeLocalStorage() : localStore;
  if (!store) return;
  if (slotId === LEGACY_AUTOSAVE_KEY) {
    try {
      store.removeItem(LEGACY_AUTOSAVE_KEY);
    } catch {
      // ignore
    }
    return;
  }
  releaseInstanceAutosave(slotId, store, false);
  if (alsoClearMatchingLegacyRaw !== undefined) {
    try {
      if (store.getItem(LEGACY_AUTOSAVE_KEY) === alsoClearMatchingLegacyRaw) {
        store.removeItem(LEGACY_AUTOSAVE_KEY);
      }
    } catch {
      // ignore
    }
  }
}

/**
 * List all crash-recovery snapshots available (newest first):
 * - Includes detached/non-live crashed/abandoned sibling slots, PLUS legacy `free2dcad_autosave_v2` if present.
 * - Strictly excludes `currentInstanceId` (active working slot) AND active live sibling windows!
 */
export function listRecoverableAutosaves(
  currentInstanceId: string,
  localStore?: StorageLike | null,
  nowMs = Date.now(),
): RecoverableAutosave[] {
  const store = localStore === undefined ? safeLocalStorage() : localStore;
  if (!store) return [];

  const liveMap = readLiveInstances(store, nowMs);
  const index = readAutosaveIndex(store);
  const seen = new Set<string>([currentInstanceId]);
  const out: RecoverableAutosave[] = [];

  // 1. Non-live crashed/abandoned slots from index (newest first)
  for (const entry of index) {
    if (seen.has(entry.id)) continue;
    if (entry.id in liveMap) continue;
    try {
      const raw = store.getItem(instanceAutosaveKey(entry.id));
      if (raw) {
        out.push({
          id: entry.id,
          name: entry.name,
          raw,
          updatedAt: entry.updatedAt,
          ...(entry.drawings ? { drawings: entry.drawings } : {}),
          ...(entry.chars !== undefined ? { chars: entry.chars } : {}),
        });
        seen.add(entry.id);
      }
    } catch {
      // ignore
    }
  }

  // 2. Any unindexed orphaned non-live slots still in localStorage
  for (const k of enumeratePrefixedKeys(store)) {
    const id = k.slice(INSTANCE_AUTOSAVE_PREFIX.length);
    if (seen.has(id) || id in liveMap) continue;
    try {
      const raw = store.getItem(k);
      if (raw) {
        out.push({ id, name: 'Autosave_Restored', raw, updatedAt: 0 });
        seen.add(id);
      }
    } catch {
      // ignore
    }
  }

  // 3. Legacy single-key fallback (`free2dcad_autosave_v2`) if no slot already matched its exact payload
  try {
    const legacyRaw = store.getItem(LEGACY_AUTOSAVE_KEY);
    if (legacyRaw && !out.some((item) => item.raw === legacyRaw)) {
      out.push({
        id: LEGACY_AUTOSAVE_KEY,
        name: 'Legacy_Autosave',
        raw: legacyRaw,
        updatedAt: 0,
        isLegacy: true,
      });
    }
  } catch {
    // ignore
  }

  return out;
}

/**
 * Read the best autosave for `instanceId`:
 * - Prefers `instanceId`'s own isolated slot first, then newest non-live crashed slot, then legacy key.
 * - NEVER returns another active live window's working draft!
 */
export function readBestAutosave(
  instanceId: string,
  localStore?: StorageLike | null,
  nowMs = Date.now(),
): { raw: string; sourceInstanceId: string | null } | null {
  const store = localStore === undefined ? safeLocalStorage() : localStore;
  if (!store) return null;
  try {
    const own = store.getItem(instanceAutosaveKey(instanceId));
    if (own) return { raw: own, sourceInstanceId: instanceId };

    const recoverable = listRecoverableAutosaves(instanceId, store, nowMs);
    if (recoverable.length > 0) {
      return {
        raw: recoverable[0].raw,
        sourceInstanceId: recoverable[0].isLegacy ? null : recoverable[0].id,
      };
    }
  } catch {
    // ignore
  }
  return null;
}

/* ============================================================================
 * Async IndexedDB Autosave Store for Heavy Drawings (eliminates 80 MB+
 * synchronous localStorage JSON.stringify stalls and 5 MB quota failures!)
 * ============================================================================ */

const IDB_NAME = 'free2dcad_autosave_idb_v1';
const IDB_STORE = 'slots';
const IDB_VERSION = 1;
/** Keep durable deletion tombstones for at least 10 min (>10x Chromium's ~1 min localStorage disk flush). */
export const RECOVERY_TOMBSTONE_TTL_MS = 10 * 60 * 1000;
const MAX_RECOVERY_TOMBSTONES = 64;

interface IdBAutosaveRecord {
  id: string;
  name?: string;
  /** Blob since large-drawing autosaves stream to disk; older slots may still hold a string. Absent on tombstones. */
  raw?: string | Blob;
  updatedAt: number;
  drawings?: AutosaveDrawingInfo[];
  /** Size of `raw` when written (gendan-varig-kopi-01); absent on records from beta.38 and older. */
  bytes?: number;
  /** Durable deletion marker (no drawing data): suppresses stale unflushed localStorage copies with updatedAt <= deletedAt. */
  deletedAt?: number;
}

function isIdbTombstone(r: IdBAutosaveRecord | undefined | null): r is IdBAutosaveRecord & { deletedAt: number } {
  return Boolean(r && r.id && !r.raw && typeof r.deletedAt === 'number' && Number.isFinite(r.deletedAt) && r.deletedAt > 0);
}

function pruneTombstonesInStore(
  store: IDBObjectStore,
  all: readonly IdBAutosaveRecord[],
  excludeId: string | null,
  nowMs: number,
  localStore?: StorageLike | null,
): void {
  const localIds = new Set(readAutosaveIndex(localStore).map((e) => e.id));
  const kept: Array<IdBAutosaveRecord & { deletedAt: number }> = [];
  for (const r of all) {
    if (!isIdbTombstone(r) || r.id === excludeId) continue;
    if (!localIds.has(r.id) && nowMs - r.deletedAt > RECOVERY_TOMBSTONE_TTL_MS) {
      store.delete(r.id);
    } else {
      kept.push(r);
    }
  }
  if (kept.length > MAX_RECOVERY_TOMBSTONES) {
    kept.sort((a, b) => b.deletedAt - a.deletedAt);
    for (let i = MAX_RECOVERY_TOMBSTONES; i < kept.length; i++) {
      store.delete(kept[i].id);
    }
  }
}

/**
 * gendan-varig-kopi-01: Chromium keeps localStorage changes in memory and writes them to disk later (after a burst
 * of changes at most about once a minute), so a crash of the whole browser lost the last minute of work. Every
 * recovery copy is therefore also written to IndexedDB, whose transactions are committed to disk before they
 * report `complete`. `strict` asks the browser to flush that commit to the disk itself (not only to the operating
 * system), so it also survives a power cut or a crash of the PC. Browsers without the option ignore it.
 */
const DURABLE_TX: IDBTransactionOptions = { durability: 'strict' };

/**
 * Text of a recoverable autosave payload. IndexedDB slots keep their JSON in a Blob so that
 * listing, pruning and the 10 s recovery heartbeat never load a (possibly 100+ MB) payload.
 */
export async function readAutosaveRawText(raw: string | Blob): Promise<string> {
  return typeof raw === 'string' ? raw : raw.text();
}

/**
 * Fast O(blocks) check to decide whether a document (or list of dirty documents) is too large
 * for synchronous 5 MB `localStorage` autosave and should be persisted asynchronously to IndexedDB.
 */
export function isHeavyAutosaveDoc(doc: {
  entities: readonly unknown[];
  blocks: Record<string, { entities: readonly unknown[] }>;
}): boolean {
  if (doc.entities.length > 4000) return true;
  let blockEnts = 0;
  for (const blk of Object.values(doc.blocks)) {
    blockEnts += blk.entities.length;
    if (blockEnts > 12000) return true;
  }
  return false;
}

function openAutosaveIdb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Ordering of one window's recovery copy. Every write, release or delete of it bumps its generation
 * synchronously, so a slow background autosave can tell that something newer happened while it was
 * serializing (and must not overwrite it or clear the newer copy). IndexedDB writes/deletes of a slot run
 * one after another in call order: each opens its own connection, which could otherwise reorder them.
 */
const autosaveGenerations = new Map<string, number>();
const autosaveIdbQueues = new Map<string, Promise<void>>();

export function autosaveGeneration(instanceId: string): number {
  return autosaveGenerations.get(instanceId) ?? 0;
}

function bumpAutosaveGeneration(instanceId: string): void {
  autosaveGenerations.set(instanceId, autosaveGeneration(instanceId) + 1);
}

/**
 * Runs `op` once every earlier queued IndexedDB operation on the same slot has created its transaction (it
 * calls `txCreated`) or settled. IndexedDB runs read/write transactions on one store in creation order, so
 * this keeps call order without making a last write (e.g. on pagehide) wait for a large earlier one to commit.
 */
export function enqueueAutosaveIdbOp<T>(instanceId: string, op: (txCreated: () => void) => Promise<T>): Promise<T> {
  const prev = autosaveIdbQueues.get(instanceId) ?? Promise.resolve();
  let markCreated: () => void = () => {};
  const created = new Promise<void>((resolve) => {
    markCreated = resolve;
  });
  const result = prev.then(() => op(markCreated));
  const tail = Promise.race([
    created,
    result.then(
      () => undefined,
      () => undefined,
    ),
  ]);
  autosaveIdbQueues.set(instanceId, tail);
  void tail.then(() => {
    if (autosaveIdbQueues.get(instanceId) === tail) autosaveIdbQueues.delete(instanceId);
  });
  return result;
}

export function writeLargeAutosaveIdb(
  instanceId: string,
  docName: AutosaveLabel,
  raw: string | Blob,
  nowMs = Date.now(),
  localStore?: StorageLike | null,
): Promise<boolean> {
  const effectiveNow = monotonicAutosaveNow(instanceId, nowMs, localStore);
  clearInstanceAutosaveMarker(instanceId, localStore);
  bumpAutosaveGeneration(instanceId);
  return enqueueAutosaveIdbOp(instanceId, (txCreated) => writeLargeAutosaveIdbNow(instanceId, docName, raw, effectiveNow, txCreated, localStore));
}

async function writeLargeAutosaveIdbNow(
  instanceId: string,
  docName: AutosaveLabel,
  raw: string | Blob,
  nowMs: number,
  txCreated: () => void,
  localStore?: StorageLike | null,
): Promise<boolean> {
  const db = await openAutosaveIdb();
  if (!db) return false;
  let ok = false;
  try {
    const liveMap = readLiveInstances(localStore, nowMs);
    const payload = typeof raw === 'string' ? new Blob([raw], { type: 'application/json' }) : raw;
    ok = await new Promise<boolean>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite', DURABLE_TX);
      const store = tx.objectStore(IDB_STORE);
      // Replaces any prior copy or deletion tombstone on the same slot key atomically in one transaction.
      store.put({ id: instanceId, ...labelParts(docName), raw: payload, updatedAt: nowMs, bytes: payload.size } satisfies IdBAutosaveRecord);
      txCreated();

      // Prune oldest inactive real IDB recovery slots beyond MAX_INACTIVE_AUTOSAVE_SLOTS (never count tombstones
      // against real copies) and prune expired tombstones separately.
      const getAllReq = store.getAll();
      getAllReq.onsuccess = () => {
        const all = (getAllReq.result as IdBAutosaveRecord[] | undefined) ?? [];
        const inactive = all
          .filter((r) => Boolean(r.raw) && r.id !== instanceId && !(r.id in liveMap))
          .sort((a, b) => b.updatedAt - a.updatedAt);
        for (let i = MAX_INACTIVE_AUTOSAVE_SLOTS; i < inactive.length; i++) {
          store.delete(inactive[i].id);
        }
        pruneTombstonesInStore(store, all, instanceId, nowMs, localStore);
      };

      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
      tx.onabort = () => {
        db.close();
        resolve(false);
      };
    });
  } catch {
    try {
      db.close();
    } catch {
      // ignore
    }
    ok = false;
  }
  // If writing the new copy to IDB failed (e.g. quota full while localStorage succeeded), clear ONLY a stale
  // deletion tombstone on this slot key (never a prior whole copy with drawing data!) so a backward-adjusted
  // clock never hides the new localStorage-only copy without risking data loss.
  if (!ok) {
    await deleteTombstoneOnlyIdbNow(instanceId);
  }
  return ok;
}

async function deleteTombstoneOnlyIdbNow(instanceId: string): Promise<void> {
  const db = await openAutosaveIdb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite', DURABLE_TX);
      const store = tx.objectStore(IDB_STORE);
      const getReq = store.get(instanceId);
      getReq.onsuccess = () => {
        const rec = getReq.result as IdBAutosaveRecord | undefined;
        if (isIdbTombstone(rec)) store.delete(instanceId);
      };
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); resolve(); };
    });
  } catch {
    try { db.close(); } catch { /* ignore */ }
  }
}

/**
 * Outcome of one background recovery-copy write:
 * - `written`: stored, and still the newest copy;
 * - `abandoned`: a newer write, release or delete happened while it was prepared, so it was not written
 *   (whatever overtook it may hold older content: check again);
 * - `superseded`: stored, but something newer followed (leave that one alone);
 * - `too-large`: the copy would be too large to restore (preparing threw `SaveTooLargeError`);
 * - `failed`: preparing or storing failed otherwise.
 */
export type LargeAutosaveWriteOutcome = 'written' | 'abandoned' | 'superseded' | 'too-large' | 'failed';

/**
 * One background write of this window's recovery copy whose content is prepared asynchronously (serialized
 * in time slices). `prepare` gets `isStale` to stop early once a newer write, release or delete happened;
 * an older snapshot is then never written, and a copy that is no longer the newest is never reported as
 * `written` (so the caller does not clear the newer copy or mark edits as saved).
 */
export async function runLargeAutosaveIdbWrite(
  instanceId: string,
  docName: AutosaveLabel,
  prepare: (isStale: () => boolean) => Promise<Blob | string | null>,
  write: (instanceId: string, docName: AutosaveLabel, raw: string | Blob) => Promise<boolean> = writeLargeAutosaveIdb,
): Promise<LargeAutosaveWriteOutcome> {
  const startGen = autosaveGeneration(instanceId);
  const isStale = () => autosaveGeneration(instanceId) !== startGen;
  let raw: Blob | string | null;
  try {
    raw = await prepare(isStale);
  } catch (err) {
    return err instanceof SaveTooLargeError ? 'too-large' : 'failed';
  }
  if (isStale()) return 'abandoned';
  if (raw === null) return 'failed';
  const written = write(instanceId, docName, raw);
  const writeGen = autosaveGeneration(instanceId);
  let ok: boolean;
  try {
    ok = await written;
  } catch {
    return 'failed';
  }
  if (!ok) return 'failed';
  return autosaveGeneration(instanceId) === writeGen ? 'written' : 'superseded';
}

/**
 * Writes a recovery copy that is prepared from the next tick on (so the caller, e.g. a save, returns first),
 * unless a newer write, release or delete of this window's copy happens before it is stored: its content would
 * then be older than what is stored (it resolves `skipped`). `onWritten` runs only once it is stored and still the
 * newest copy; the promise resolves with the outcome after that.
 * Scheduling it also invalidates any background write still being prepared (its snapshot is from before the
 * save that schedules this): that one reports `abandoned` instead of overwriting or outliving this copy.
 */
export function scheduleLargeAutosaveIdbWrite(
  instanceId: string,
  docName: AutosaveLabel,
  prepare: (isStale: () => boolean) => Promise<Blob | string | null>,
  onWritten?: () => void,
  write: (instanceId: string, docName: AutosaveLabel, raw: string | Blob) => Promise<boolean> = writeLargeAutosaveIdb,
): Promise<LargeAutosaveWriteOutcome | 'skipped'> {
  bumpAutosaveGeneration(instanceId);
  const scheduledGen = autosaveGeneration(instanceId);
  return new Promise((resolve) => {
    setTimeout(() => {
      if (autosaveGeneration(instanceId) !== scheduledGen) {
        resolve('skipped');
        return;
      }
      void runLargeAutosaveIdbWrite(instanceId, docName, prepare, write)
        .catch(() => 'failed' as const)
        .then((outcome) => {
          if (outcome === 'written') onWritten?.();
          resolve(outcome);
        });
    }, 0);
  });
}

export function deleteLargeAutosaveIdb(instanceId: string): Promise<void> {
  bumpAutosaveGeneration(instanceId);
  return enqueueAutosaveIdbOp(instanceId, (txCreated) => deleteLargeAutosaveIdbNow(instanceId, txCreated));
}

async function deleteLargeAutosaveIdbNow(instanceId: string, txCreated: () => void): Promise<void> {
  const db = await openAutosaveIdb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite', DURABLE_TX);
      tx.objectStore(IDB_STORE).delete(instanceId);
      txCreated();
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    });
  } catch {
    try {
      db.close();
    } catch {
      // ignore
    }
  }
}

/**
 * Detach an existing own-window IndexedDB autosave slot on boot into an immutable recovery slot so a fresh reload or
 * new edit never destroys an unrecovered drawing. `targetId` is the slot the localStorage copy of the same window was
 * detached into at boot (gendan-varig-kopi-01): both copies of one drawing then share one id, so the newest whole
 * one is chosen and the drawing is never listed twice. Without it a new `rec_idb_*` slot is made.
 */
export function detachOwnLargeAutosaveIdb(instanceId: string, nowMs = Date.now(), targetId?: string | null): Promise<boolean> {
  return enqueueAutosaveIdbOp(instanceId, (txCreated) => detachOwnLargeAutosaveIdbNow(instanceId, nowMs, targetId ?? null, txCreated));
}

async function detachOwnLargeAutosaveIdbNow(instanceId: string, nowMs: number, targetId: string | null, txCreated: () => void): Promise<boolean> {
  const db = await openAutosaveIdb();
  if (!db) return false;
  try {
    return await new Promise<boolean>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite', DURABLE_TX);
      const store = tx.objectStore(IDB_STORE);
      const getReq = store.get(instanceId);
      txCreated();
      let detached = false;
      getReq.onsuccess = () => {
        const rec = getReq.result as IdBAutosaveRecord | undefined;
        if (rec && rec.raw) {
          if (isAutosaveClearedForRecord(instanceId, rec.updatedAt || 0)) {
            // This exact IDB copy was already cleanly cleared (e.g. Undo back to saved file right before reload);
            // finish deleting it instead of resurrecting undone work.
            store.delete(instanceId);
            return;
          }
          const recId = targetId && targetId !== instanceId
            ? targetId
            : `rec_idb_${nowMs.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
          store.put({
            id: recId,
            name: rec.name,
            raw: rec.raw,
            updatedAt: rec.updatedAt || nowMs,
            ...(rec.drawings ? { drawings: rec.drawings } : {}),
            ...(typeof rec.bytes === 'number' ? { bytes: rec.bytes } : {}),
          } satisfies IdBAutosaveRecord);
          store.delete(instanceId);
          detached = true;
        } else if (isIdbTombstone(rec) && targetId && targetId !== instanceId) {
          // When the browser restores the same window ID on restart, move the tombstone along with the
          // detached localStorage slot so an unflushed pre-delete copy does not reappear under targetId.
          store.put({
            id: targetId,
            deletedAt: rec.deletedAt,
            updatedAt: rec.deletedAt,
          } satisfies IdBAutosaveRecord);
          store.delete(instanceId);
          detached = true;
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve(detached);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
      tx.onabort = () => {
        db.close();
        resolve(false);
      };
    });
  } catch {
    try {
      db.close();
    } catch {
      // ignore
    }
    return false;
  }
}

export function markRecoveryCopyDeletedIdb(
  slotId: string,
  minDeletedAt = Date.now(),
  localStore?: StorageLike | null,
): Promise<void> {
  bumpAutosaveGeneration(slotId);
  return enqueueAutosaveIdbOp(slotId, (txCreated) => markRecoveryCopyDeletedIdbNow(slotId, minDeletedAt, localStore, txCreated));
}

async function markRecoveryCopyDeletedIdbNow(
  slotId: string,
  minDeletedAt: number,
  localStore: StorageLike | null | undefined,
  txCreated: () => void,
): Promise<void> {
  const db = await openAutosaveIdb();
  if (!db) return;
  let ok = false;
  try {
    ok = await new Promise<boolean>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite', DURABLE_TX);
      const store = tx.objectStore(IDB_STORE);
      const getReq = store.get(slotId);
      txCreated();
      getReq.onsuccess = () => {
        const existing = getReq.result as IdBAutosaveRecord | undefined;
        const prevUpdated = existing && typeof existing.updatedAt === 'number' && Number.isFinite(existing.updatedAt) ? existing.updatedAt : 0;
        const prevDeleted = existing && typeof existing.deletedAt === 'number' && Number.isFinite(existing.deletedAt) ? existing.deletedAt : 0;
        const deletedAt = Math.max(minDeletedAt, prevUpdated, prevDeleted);
        store.put({ id: slotId, deletedAt, updatedAt: deletedAt } satisfies IdBAutosaveRecord);
        const allReq = store.getAll();
        allReq.onsuccess = () => {
          const all = (allReq.result as IdBAutosaveRecord[] | undefined) ?? [];
          pruneTombstonesInStore(store, all, slotId, deletedAt, localStore);
        };
      };
      tx.oncomplete = () => {
        db.close();
        resolve(true);
      };
      tx.onerror = () => {
        db.close();
        resolve(false);
      };
      tx.onabort = () => {
        db.close();
        resolve(false);
      };
    });
  } catch {
    try {
      db.close();
    } catch {
      // ignore
    }
    ok = false;
  }
  if (!ok) {
    // If the tombstone could not be written, fall back to deleting the record as before.
    await deleteLargeAutosaveIdbNow(slotId, () => {});
  }
}

async function pruneExpiredTombstonesIdb(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await openAutosaveIdb();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite', DURABLE_TX);
      const store = tx.objectStore(IDB_STORE);
      for (const id of ids) {
        const req = store.get(id);
        req.onsuccess = () => {
          const rec = req.result as IdBAutosaveRecord | undefined;
          if (isIdbTombstone(rec)) store.delete(id);
        };
      }
      tx.oncomplete = () => { db.close(); resolve(); };
      tx.onerror = () => { db.close(); resolve(); };
      tx.onabort = () => { db.close(); resolve(); };
    });
  } catch {
    try { db.close(); } catch { /* ignore */ }
  }
}

async function readAutosaveIdbState(
  excludeInstanceId?: string,
  nowMs = Date.now(),
  localStore?: StorageLike | null,
): Promise<{ copies: RecoverableIdbAutosave[]; tombstones: Map<string, number> }> {
  const db = await openAutosaveIdb();
  if (!db) return { copies: [], tombstones: new Map() };
  try {
    const liveMap = readLiveInstances(localStore, nowMs);
    return await new Promise<{ copies: RecoverableIdbAutosave[]; tombstones: Map<string, number> }>((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).getAll();
      req.onsuccess = () => {
        const rows = (req.result as IdBAutosaveRecord[] | undefined) ?? [];
        const copies: RecoverableIdbAutosave[] = [];
        const tombstones = new Map<string, number>();
        for (const r of rows) {
          if (!r || !r.id) continue;
          if (isIdbTombstone(r)) {
            tombstones.set(r.id, r.deletedAt);
            continue;
          }
          if (!r.raw) continue;
          if (r.id === excludeInstanceId || r.id in liveMap) continue;
          if (isAutosaveClearedForRecord(r.id, r.updatedAt || 0)) continue;
          const drawings = sanitizeDrawingInfos(r.drawings);
          copies.push({
            id: r.id,
            name: r.name || 'Autosave_Restored',
            raw: r.raw,
            updatedAt: r.updatedAt || 0,
            isIdb: true,
            ...(drawings ? { drawings } : {}),
            ...(typeof r.bytes === 'number' && Number.isFinite(r.bytes) ? { bytes: r.bytes } : {}),
          });
        }
        copies.sort((a, b) => b.updatedAt - a.updatedAt);
        db.close();
        resolve({ copies, tombstones });
      };
      req.onerror = () => {
        db.close();
        resolve({ copies: [], tombstones: new Map() });
      };
    });
  } catch {
    try {
      db.close();
    } catch {
      // ignore
    }
    return { copies: [], tombstones: new Map() };
  }
}

/** List recoverable non-live IndexedDB autosaves, newest first. */
export async function listLargeAutosavesIdb(
  excludeInstanceId?: string,
  nowMs = Date.now(),
): Promise<RecoverableIdbAutosave[]> {
  return (await readAutosaveIdbState(excludeInstanceId, nowMs)).copies;
}

/* ============================================================================
 * gendan-varig-kopi-01: every recovery copy is kept twice — in localStorage (synchronous: survives a closed tab
 * and F5, also when the page is gone before an asynchronous write could finish) and durably in IndexedDB (survives
 * a crash of the whole browser or the PC; localStorage reaches the disk only up to about a minute later). Both
 * copies of one window share its slot id; at start the newest whole copy of each slot is shown.
 * ============================================================================ */

export interface RecoveryCopyWrite {
  /** The localStorage copy was written (synchronously). */
  local: boolean;
  /** Resolves true once the durable IndexedDB copy is committed; false when IndexedDB is missing, blocked or full. */
  durable: Promise<boolean>;
}

/**
 * Write this window's recovery copy to localStorage and, with the same time stamp, durably to IndexedDB.
 * `replaceSlotId`: a non-live copy being restored, evicted first if localStorage is short of room.
 */
export function writeRecoveryCopy(
  instanceId: string,
  docName: AutosaveLabel,
  serialized: string,
  opts: { replaceSlotId?: string | null; nowMs?: number; localStore?: StorageLike | null } = {},
): RecoveryCopyWrite {
  const nowMs = monotonicAutosaveNow(instanceId, opts.nowMs ?? Date.now(), opts.localStore);
  let local = false;
  try {
    local = writeInstanceAutosave(instanceId, docName, serialized, opts.localStore, nowMs, opts.replaceSlotId ?? null);
  } catch {
    local = false;
  }
  const durable = writeLargeAutosaveIdb(instanceId, docName, serialized, nowMs, opts.localStore).catch(() => false);
  return { local, durable };
}

/**
 * Remove a recovery copy for good from both stores (Restore, Discard, Save, Close).
 * Writes a durable IndexedDB tombstone by default so unflushed localStorage copies cannot resurrect after a crash.
 * Pass `{ writeTombstone: false }` when deleting a restored source whose replacement copy is not durably confirmed.
 */
export async function deleteRecoveryCopy(
  slotId: string,
  alsoClearMatchingLegacyRaw?: string,
  localStore?: StorageLike | null,
  nowMs = Date.now(),
  opts: { writeTombstone?: boolean } = {},
): Promise<void> {
  const existingLocal = readAutosaveIndex(localStore).find((e) => e.id === slotId);
  const localUpdatedAt =
    existingLocal && typeof existingLocal.updatedAt === 'number' && Number.isFinite(existingLocal.updatedAt)
      ? existingLocal.updatedAt
      : 0;
  deleteAutosaveSlot(slotId, localStore, alsoClearMatchingLegacyRaw);
  if (slotId === LEGACY_AUTOSAVE_KEY) return;
  if (opts.writeTombstone === false) {
    await deleteLargeAutosaveIdb(slotId);
    return;
  }
  await markRecoveryCopyDeletedIdb(slotId, Math.max(nowMs, localUpdatedAt), localStore);
}

/**
 * Replace a non-live recovery copy with what is left of it (some of its drawings were restored or discarded),
 * keeping its time. Writes the durable copy first and only then removes the localStorage one, so a crash in between
 * never leaves only the old copy; without IndexedDB it rewrites the localStorage copy. False: nothing was changed.
 */
export async function rewriteRecoveryCopy(
  slotId: string,
  label: AutosaveLabel,
  raw: string,
  updatedAt: number,
  localStore?: StorageLike | null,
): Promise<boolean> {
  if (slotId === LEGACY_AUTOSAVE_KEY) return rewriteRecoverySlot(slotId, label, raw, updatedAt, localStore);
  if (await writeLargeAutosaveIdb(slotId, label, raw, updatedAt).catch(() => false)) {
    releaseInstanceAutosave(slotId, localStore);
    return true;
  }
  if (!rewriteRecoverySlot(slotId, label, raw, updatedAt, localStore)) return false;
  // An older durable copy of the slot must not come back in place of what is left.
  await deleteLargeAutosaveIdb(slotId);
  return true;
}

/** Copies up to this size are read and parsed to check that they are whole; larger ones are checked by size. */
export const RECOVERY_PARSE_CHECK_MAX = 8 * 1024 * 1024;
const wholeCopyCache = new Map<string, boolean>();

function parsesAsCopy(text: string): boolean {
  try {
    const v: unknown = JSON.parse(text);
    return Boolean(v) && typeof v === 'object';
  } catch {
    return false;
  }
}

/**
 * Whether a recovery copy is whole: its size is the one recorded when it was written (when recorded; copies from
 * beta.38 and older have none), and a copy that is not very large is readable JSON. Remembered per version of the
 * copy, so the 10 s refresh never parses a copy twice.
 */
export async function isWholeRecoveryCopy(copy: AnyRecoverableAutosave): Promise<boolean> {
  const size = typeof copy.raw === 'string' ? copy.raw.length : copy.raw.size;
  const key = `${copy.isIdb ? 'idb' : 'ls'}|${copy.id}|${copy.updatedAt}|${size}|${copy.chars ?? ''}|${copy.bytes ?? ''}`;
  const known = wholeCopyCache.get(key);
  if (known !== undefined) return known;
  let whole: boolean;
  try {
    if (typeof copy.raw === 'string') {
      whole = (copy.chars === undefined || copy.chars === copy.raw.length) && parsesAsCopy(copy.raw);
    } else {
      whole = (copy.bytes === undefined || copy.bytes === copy.raw.size) &&
        (copy.raw.size > RECOVERY_PARSE_CHECK_MAX || parsesAsCopy(await copy.raw.text()));
    }
  } catch {
    whole = false;
  }
  if (wholeCopyCache.size > 200) wholeCopyCache.clear();
  wholeCopyCache.set(key, whole);
  return whole;
}

/**
 * One copy per slot: the newest whole one (on equal time the durable IndexedDB copy, which is written last and
 * replaces the other when a copy is rewritten). A half-written or damaged copy never wins over an older whole one;
 * when no copy of a slot is whole, the newest is kept so the user sees it and can discard it. Newest slot first.
 * Copies of a slot are only checked when there is more than one, so the usual single copy costs nothing.
 */
export async function pickNewestWholeCopies(
  copies: readonly AnyRecoverableAutosave[],
  isWhole: (copy: AnyRecoverableAutosave) => Promise<boolean> = isWholeRecoveryCopy,
): Promise<AnyRecoverableAutosave[]> {
  const bySlot = new Map<string, AnyRecoverableAutosave[]>();
  for (const c of copies) {
    const list = bySlot.get(c.id);
    if (list) list.push(c);
    else bySlot.set(c.id, [c]);
  }
  const out: AnyRecoverableAutosave[] = [];
  for (const list of bySlot.values()) {
    if (list.length === 1) {
      out.push(list[0]);
      continue;
    }
    const ordered = [...list].sort((a, b) => b.updatedAt - a.updatedAt || Number(Boolean(b.isIdb)) - Number(Boolean(a.isIdb)));
    let chosen: AnyRecoverableAutosave | null = null;
    for (const c of ordered) {
      if (await isWhole(c)) {
        chosen = c;
        break;
      }
    }
    out.push(chosen ?? ordered[0]);
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

/** Every recovery copy other windows left behind (crashed, closed or reloaded), newest whole copy per slot. */
export async function listRecoveryCopies(
  currentInstanceId: string,
  nowMs = Date.now(),
  localStore?: StorageLike | null,
): Promise<AnyRecoverableAutosave[]> {
  const local = listRecoverableAutosaves(currentInstanceId, localStore, nowMs);
  const { copies: durable, tombstones } = await readAutosaveIdbState(currentInstanceId, nowMs, localStore);
  const localIds = new Set(local.map((c) => c.id));
  const liveLocal = local.filter((c) => {
    const deletedAt = tombstones.get(c.id);
    if (deletedAt === undefined) return true;
    // Never filter a copy without a readable positive timestamp.
    if (typeof c.updatedAt !== 'number' || !Number.isFinite(c.updatedAt) || c.updatedAt <= 0) return true;
    if (c.updatedAt <= deletedAt) {
      deleteAutosaveSlot(c.id, localStore);
      return false;
    }
    return true;
  });
  const expiredTombIds: string[] = [];
  for (const [id, deletedAt] of tombstones) {
    if (!localIds.has(id) && nowMs - deletedAt > RECOVERY_TOMBSTONE_TTL_MS) {
      expiredTombIds.push(id);
    }
  }
  if (expiredTombIds.length > 0) {
    void pruneExpiredTombstonesIdb(expiredTombIds);
  }
  return pickNewestWholeCopies([...liveLocal, ...durable]);
}
