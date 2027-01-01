/**
 * seneste-filer-web: Recent Drawings in the browser edition.
 *
 * Everything stays in the user's own browser profile: a separate IndexedDB database (never the autosave one) holds,
 * per drawing, its file name, when it was last opened or saved, how it got there (opened, saved where the user
 * chose, or downloaded), the browser's file handle when the browser can keep one (Edge, Chrome) and a local copy of
 * the bytes. No network, no usage statistics. The desktop app keeps its own behaviour (nothing here runs there).
 *
 * The list has its own limits: at most RECENT_MAX drawings and RECENT_MAX templates, a local copy only up to
 * COPY_MAX_BYTES per file and COPIES_MAX_BYTES in all (the oldest copies go first), and a copy is only written while
 * the browser leaves STORAGE_RESERVE_BYTES free for autosave and crash recovery. Any failure (a private window, a
 * full disk, a blocked database) leaves the list as it was and never makes Save or Open fail.
 */
import { getTauriInvoke } from './appPreferences';

export type RecentKind = 'drawing' | 'template';
/** How the file got where it is: opened from the computer, saved where the user chose, or downloaded. */
export type RecentHow = 'opened' | 'picked' | 'downloaded';

export interface RecentEntry {
  id: string;
  kind: RecentKind;
  name: string;
  /** Last time the drawing was opened or saved (ms). */
  at: number;
  how: RecentHow;
  /** The browser's own handle to the file on disk (Edge, Chrome). Never a path. */
  handle?: FileSystemFileHandle;
  /** Local copy of the file as last opened or saved in Desk2D. */
  copy?: Blob;
  copyAt?: number;
  /** Disk timestamp of a copy read through a handle, for comparing later reads of that same file. */
  fileTime?: number;
  /** Fingerprint of the local copy (see duplicateOpen.fileFingerprint). */
  hash?: string | null;
}

export interface RecentBackend {
  all(): Promise<RecentEntry[]>;
  put(entry: RecentEntry): Promise<void>;
  remove(id: string): Promise<void>;
  clear(): Promise<void>;
}

export const RECENT_DB_NAME = 'desk2d_recent_files_v1';
const RECENT_STORE = 'entries';
export const RECENT_MAX = 10;
export const COPY_MAX_BYTES = 10 * 1024 * 1024;
export const COPIES_MAX_BYTES = 50 * 1024 * 1024;
/** Space the browser must still have free after a local copy is written, so autosave always has room. */
export const STORAGE_RESERVE_BYTES = 200 * 1024 * 1024;
/** File timestamps this close cannot reliably establish which version is newer. */
const SAME_TIME_MS = 2000;

export function recentKindOf(name: string): RecentKind | null {
  const lower = name.toLowerCase();
  if (/\.(f2d|dxf|dwg)$/.test(lower)) return 'drawing';
  if (/\.(dwt|f2dt)$/.test(lower)) return 'template';
  return null;
}

/** Only the browser edition keeps the list; the desktop app is unchanged. */
export function recentDrawingsAvailable(win: unknown = typeof window !== 'undefined' ? window : undefined): boolean {
  if (!win || getTauriInvoke(win)) return false;
  try {
    return typeof (win as { indexedDB?: unknown }).indexedDB !== 'undefined' && (win as { indexedDB?: unknown }).indexedDB !== null;
  } catch {
    return false;
  }
}

/** Newest first. */
export function sortRecent(entries: readonly RecentEntry[]): RecentEntry[] {
  return [...entries].sort((a, b) => b.at - a.at);
}

async function sameHandle(a?: FileSystemFileHandle, b?: FileSystemFileHandle): Promise<boolean | null> {
  if (!a || !b) return null;
  try {
    return await a.isSameEntry(b);
  } catch {
    return false;
  }
}

/** The entry this file replaces: the same file on disk, or (when either has no handle) the same name and kind. */
export async function findSameRecent(entries: readonly RecentEntry[], kind: RecentKind, name: string,
  handle?: FileSystemFileHandle): Promise<RecentEntry | undefined> {
  let byName: RecentEntry | undefined;
  for (const entry of entries) {
    if (entry.kind !== kind) continue;
    const same = await sameHandle(entry.handle, handle);
    if (same === true) return entry;
    // Prefer a confirmed identity over a name, even if a download was listed first.
    if (same === null && entry.name.toLowerCase() === name.toLowerCase() && (!byName || entry.at > byName.at)) {
      byName = entry;
    }
  }
  return byName;
}

export interface StorageRoom { quota?: number; usage?: number }

export interface RememberInput {
  name: string;
  how: RecentHow;
  handle?: FileSystemFileHandle;
  bytes?: Blob;
  hash?: string | null;
  /** The file's own time (File.lastModified) when it was opened. */
  fileTime?: number;
  /** Opened from this list: keep the line's handle and copy, only move it to the top. */
  fromEntry?: string;
}

export interface RememberResult {
  /** The file just opened is older than a copy Desk2D saved later under the same name. */
  newer?: RecentEntry;
  entry?: RecentEntry;
}

function newId(): string {
  try {
    return 'r_' + crypto.randomUUID().replace(/-/g, '');
  } catch {
    return 'r_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
  }
}

/** Whether a local copy of `bytes` may be written now (own limit and the space autosave needs). */
export function copyFits(bytes: number, room: StorageRoom | null): boolean {
  if (!(bytes > 0) || bytes > COPY_MAX_BYTES) return false;
  if (!room || typeof room.quota !== 'number' || typeof room.usage !== 'number') return true;
  return room.quota - room.usage - bytes >= STORAGE_RESERVE_BYTES;
}

/**
 * Entries to write and remove so the list keeps its limits: RECENT_MAX lines per kind, and local copies within
 * COPIES_MAX_BYTES (the oldest copies are dropped first; their lines keep name and time).
 */
export function trimRecent(entries: readonly RecentEntry[]): { keep: RecentEntry[]; drop: string[]; stripped: RecentEntry[] } {
  const sorted = sortRecent(entries);
  const keep: RecentEntry[] = [];
  const drop: string[] = [];
  const counts: Record<RecentKind, number> = { drawing: 0, template: 0 };
  for (const entry of sorted) {
    if (counts[entry.kind] >= RECENT_MAX) drop.push(entry.id);
    else {
      counts[entry.kind]++;
      keep.push(entry);
    }
  }
  const stripped: RecentEntry[] = [];
  let total = 0;
  const byCopyAge = [...keep].sort((a, b) => (b.copyAt ?? b.at) - (a.copyAt ?? a.at));
  for (const entry of byCopyAge) {
    if (!entry.copy) continue;
    total += entry.copy.size;
    if (total > COPIES_MAX_BYTES) {
      const without = { ...entry };
      delete without.copy;
      delete without.copyAt;
      delete without.fileTime;
      delete without.hash;
      stripped.push(without);
      total -= entry.copy.size;
    }
  }
  return { keep, drop, stripped };
}

/**
 * Remember a drawing just opened or saved. Opening a file that is older than the local copy Desk2D saved later
 * under the same name never replaces that copy: the result says so, so the user can open the newer one.
 */
export async function rememberRecent(backend: RecentBackend, input: RememberInput,
  options: { now?: number; room?: () => Promise<StorageRoom | null> } = {}): Promise<RememberResult> {
  const kind = recentKindOf(input.name);
  if (!kind) return {};
  const now = options.now ?? Date.now();
  const entries = await backend.all();
  if (input.fromEntry) {
    const own = entries.find((e) => e.id === input.fromEntry);
    if (own) {
      const moved = { ...own, at: now };
      await backend.put(moved);
      return { entry: moved };
    }
  }
  const previous = await findSameRecent(entries, kind, input.name, input.handle);
  // Reopening a picked file from Recents retains its original "how", but also supplies fileTime.
  const opening = input.how === 'opened' || input.fileTime !== undefined;
  if (opening && previous?.copy) {
    if (!previous.hash || !input.hash) return {};
    if (previous.hash !== input.hash) {
      // Two reads through matching handles share a clock. A later disk edit can be only milliseconds apart.
      const diskTime = previous.handle && input.handle ? previous.fileTime : undefined;
      const previousTime = diskTime ?? previous.copyAt;
      if (previousTime === undefined || input.fileTime === undefined) return {};
      const difference = input.fileTime - previousTime;
      if (!Number.isFinite(difference)) return {};
      if (difference < -SAME_TIME_MS) return { newer: previous };
      // Keep the copy without claiming it is newer if the timestamps are inconclusive.
      if (difference <= (diskTime === undefined ? SAME_TIME_MS : 0)) return {};
    }
  }
  const entry: RecentEntry = {
    id: previous?.id ?? newId(),
    kind,
    name: input.name,
    at: now,
    how: input.how,
    ...(input.handle ? { handle: input.handle } : {}),
  };
  const bytes = input.bytes;
  if (bytes && copyFits(bytes.size, options.room ? await options.room().catch(() => null) : null)) {
    entry.copy = bytes;
    entry.copyAt = now;
    entry.hash = input.hash ?? null;
  } else if (previous?.copy && previous.hash && input.hash && previous.hash === input.hash) {
    // Same bytes as the copy already kept: keep it.
    entry.copy = previous.copy;
    entry.copyAt = previous.copyAt;
    entry.hash = previous.hash;
  }
  if (entry.copy && input.handle && input.fileTime !== undefined) {
    // Reading identical bytes from an older file must not backdate a saved copy.
    entry.fileTime = previous?.hash && previous.hash === input.hash
      ? Math.max(input.fileTime, previous.fileTime ?? previous.copyAt ?? 0)
      : input.fileTime;
  }
  await backend.put(entry);
  const others = entries.filter((e) => e.id !== entry.id);
  const { drop, stripped } = trimRecent([...others, entry]);
  for (const id of drop) await backend.remove(id);
  for (const e of stripped) await backend.put(e);
  return { entry: stripped.find((e) => e.id === entry.id) ?? entry };
}

export type RecentRead =
  | { kind: 'file'; file: File }
  | { kind: 'copy'; file: File }
  | { kind: 'missing' | 'denied'; copyAt?: number };

type PermissionHandle = FileSystemFileHandle & {
  queryPermission?(o: { mode: 'read' }): Promise<PermissionState>;
  requestPermission?(o: { mode: 'read' }): Promise<PermissionState>;
};

export function copyFileOf(entry: RecentEntry): File | null {
  if (!entry.copy) return null;
  return new File([entry.copy], entry.name, { lastModified: entry.copyAt ?? entry.at });
}

/**
 * Read a recent drawing for one click: the file itself when the browser kept a handle (asking for permission in the
 * same click), the local copy when there is no handle. A moved, deleted or refused file never falls back to the copy
 * silently: the caller asks the user.
 */
export async function readRecent(entry: RecentEntry): Promise<RecentRead> {
  const handle = entry.handle as PermissionHandle | undefined;
  if (!handle) {
    const copy = copyFileOf(entry);
    return copy ? { kind: 'copy', file: copy } : { kind: 'missing' };
  }
  const copyAt = entry.copy ? entry.copyAt ?? entry.at : undefined;
  try {
    let state: PermissionState = 'granted';
    if (handle.queryPermission) state = await handle.queryPermission({ mode: 'read' });
    if (state !== 'granted' && handle.requestPermission) state = await handle.requestPermission({ mode: 'read' });
    if (state !== 'granted') return { kind: 'denied', copyAt };
    return { kind: 'file', file: await handle.getFile() };
  } catch (error) {
    const name = (error as Error)?.name;
    return { kind: name === 'NotAllowedError' || name === 'SecurityError' ? 'denied' : 'missing', copyAt };
  }
}

/* ---------------------------------------------------------------------------------------------------------------
 * IndexedDB backend: its own database, opened lazily; every failure resolves quietly.
 * ------------------------------------------------------------------------------------------------------------- */

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function createIdbRecentBackend(factory: IDBFactory | undefined = typeof indexedDB !== 'undefined' ? indexedDB : undefined): RecentBackend {
  let opening: Promise<IDBDatabase | null> | null = null;
  const open = () => {
    if (!opening) {
      opening = new Promise<IDBDatabase | null>((resolve) => {
        try {
          if (!factory) return resolve(null);
          const req = factory.open(RECENT_DB_NAME, 1);
          req.onupgradeneeded = () => {
            if (!req.result.objectStoreNames.contains(RECENT_STORE)) req.result.createObjectStore(RECENT_STORE, { keyPath: 'id' });
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
          req.onblocked = () => resolve(null);
        } catch {
          resolve(null);
        }
      }).then((db) => {
        if (!db) opening = null;
        return db;
      });
    }
    return opening;
  };
  const run = async <T, F>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>, fallback: F): Promise<T | F> => {
    const db = await open();
    if (!db) return fallback;
    try {
      const tx = db.transaction(RECENT_STORE, mode);
      const done = new Promise<void>((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error);
      });
      // A refused write (WebKit cannot keep a file copy in a private window) fails the request first; the transaction's
      // own failure is then already answered by the fallback below.
      done.catch(() => undefined);
      const result = await idbRequest(work(tx.objectStore(RECENT_STORE)));
      await done;
      return result;
    } catch {
      return fallback;
    }
  };
  return {
    all: () => run('readonly', (s) => s.getAll() as IDBRequest<RecentEntry[]>, [] as RecentEntry[]),
    put: async (entry) => {
      const ok = await run('readwrite', (s) => s.put(entry), null);
      // A full disk or a handle that cannot be stored: keep at least the name and time.
      if (ok === null && (entry.copy || entry.handle)) {
        const slim = { ...entry };
        delete slim.copy;
        delete slim.copyAt;
        delete slim.hash;
        if (await run('readwrite', (s) => s.put(slim), null) === null) {
          delete slim.handle;
          await run('readwrite', (s) => s.put(slim), null);
        }
      }
    },
    remove: async (id) => { await run('readwrite', (s) => s.delete(id), undefined); },
    clear: async () => { await run('readwrite', (s) => s.clear(), undefined); },
  };
}

/** The browser's own estimate of free space (null when unknown). */
export async function browserStorageRoom(): Promise<StorageRoom | null> {
  try {
    const estimate = await navigator.storage?.estimate?.();
    return estimate ? { quota: estimate.quota, usage: estimate.usage } : null;
  } catch {
    return null;
  }
}

/* ---------------------------------------------------------------------------------------------------------------
 * The one list of this window: writes run one at a time, and listeners hear about every change.
 * ------------------------------------------------------------------------------------------------------------- */

type Listener = (entries: RecentEntry[]) => void;
let sharedBackend: RecentBackend | null = null;
let queue: Promise<unknown> = Promise.resolve();
const listeners = new Set<Listener>();

function backend(): RecentBackend | null {
  if (!recentDrawingsAvailable()) return null;
  if (!sharedBackend) sharedBackend = createIdbRecentBackend();
  return sharedBackend;
}

function serial<T>(work: () => Promise<T>, fallback: T): Promise<T> {
  const next = queue.then(work, work).catch(() => fallback);
  queue = next.then(() => undefined, () => undefined);
  return next;
}

async function publish(): Promise<void> {
  const store = backend();
  if (!store || !listeners.size) return;
  const entries = sortRecent(await store.all().catch(() => []));
  for (const listener of listeners) listener(entries);
}

export function subscribeRecentDrawings(listener: Listener): () => void {
  listeners.add(listener);
  const store = backend();
  if (store) void serial(async () => listener(sortRecent(await store.all().catch(() => []))), undefined);
  return () => { listeners.delete(listener); };
}

export function rememberRecentDrawing(input: RememberInput): Promise<RememberResult> {
  const store = backend();
  if (!store || !recentKindOf(input.name)) return Promise.resolve({});
  return serial(async () => {
    const result = await rememberRecent(store, input, { room: browserStorageRoom });
    await publish();
    return result;
  }, {});
}

export function removeRecentDrawing(id: string): Promise<void> {
  const store = backend();
  if (!store) return Promise.resolve();
  return serial(async () => {
    await store.remove(id);
    await publish();
  }, undefined);
}

/** Clears every line, handle and local copy. */
export function clearRecentDrawings(): Promise<void> {
  const store = backend();
  if (!store) return Promise.resolve();
  return serial(async () => {
    await store.clear();
    await publish();
  }, undefined);
}

