import { describe, expect, it, vi } from 'vitest';
import {
  COPIES_MAX_BYTES,
  COPY_MAX_BYTES,
  RECENT_MAX,
  STORAGE_RESERVE_BYTES,
  copyFits,
  readRecent,
  recentDrawingsAvailable,
  recentKindOf,
  rememberRecent,
  sortRecent,
  type RecentBackend,
  type RecentEntry,
} from './recentDrawings';

function memoryBackend(): RecentBackend & { rows: Map<string, RecentEntry> } {
  const rows = new Map<string, RecentEntry>();
  return {
    rows,
    all: async () => [...rows.values()],
    put: async (e) => { rows.set(e.id, e); },
    remove: async (id) => { rows.delete(id); },
    clear: async () => { rows.clear(); },
  };
}

const blob = (text: string) => new Blob([text]);

describe('recent drawings (browser edition)', () => {
  it('keeps drawings and templates by kind, never pictures or PDFs', () => {
    expect(recentKindOf('Plan.F2D')).toBe('drawing');
    expect(recentKindOf('plate.dxf')).toBe('drawing');
    expect(recentKindOf('plate.dwg')).toBe('drawing');
    expect(recentKindOf('A3 frame.dwt')).toBe('template');
    expect(recentKindOf('mine.f2dt')).toBe('template');
    expect(recentKindOf('photo.png')).toBeNull();
    expect(recentKindOf('scan.pdf')).toBeNull();
  });

  it('is off in the desktop app and without IndexedDB', () => {
    expect(recentDrawingsAvailable({ indexedDB: {}, __TAURI_INTERNALS__: { invoke: () => null } })).toBe(false);
    expect(recentDrawingsAvailable({})).toBe(false);
    expect(recentDrawingsAvailable({ indexedDB: {} })).toBe(true);
    expect(recentDrawingsAvailable(undefined)).toBe(false);
  });

  it('puts the newest first, replaces the same name and keeps at most RECENT_MAX per kind', async () => {
    const store = memoryBackend();
    for (let i = 0; i < RECENT_MAX + 3; i++) {
      await rememberRecent(store, { name: `d${i}.f2d`, how: 'downloaded', bytes: blob('x' + i), hash: 'h' + i }, { now: 1000 + i });
    }
    await rememberRecent(store, { name: 'frame.dwt', how: 'downloaded', bytes: blob('t') }, { now: 5000 });
    await rememberRecent(store, { name: 'd12.f2d', how: 'downloaded', bytes: blob('again'), hash: 'h12b' }, { now: 6000 });
    const all = sortRecent(await store.all());
    expect(all.filter((e) => e.kind === 'drawing')).toHaveLength(RECENT_MAX);
    expect(all[0].name).toBe('d12.f2d');
    expect(all.filter((e) => e.name === 'd12.f2d')).toHaveLength(1);
    expect(all.some((e) => e.name === 'd0.f2d')).toBe(false);
    expect(all.some((e) => e.kind === 'template' && e.name === 'frame.dwt')).toBe(true);
  });

  it('keeps a local copy only within its own limits and leaves room for autosave', async () => {
    expect(copyFits(COPY_MAX_BYTES + 1, null)).toBe(false);
    expect(copyFits(1000, null)).toBe(true);
    expect(copyFits(1000, { quota: STORAGE_RESERVE_BYTES + 500, usage: 0 })).toBe(false);
    expect(copyFits(1000, { quota: STORAGE_RESERVE_BYTES * 4, usage: STORAGE_RESERVE_BYTES })).toBe(true);
    const store = memoryBackend();
    // A full browser: the line is kept with name and time, but no copy is written.
    const full = await rememberRecent(store, { name: 'big.f2d', how: 'downloaded', bytes: blob('abc') },
      { now: 1, room: async () => ({ quota: 100, usage: 99 }) });
    expect(full.entry?.copy).toBeUndefined();
    expect(full.entry?.name).toBe('big.f2d');
    // Copies beyond COPIES_MAX_BYTES: the oldest copies are dropped, their lines stay.
    const chunk = new Blob([new Uint8Array(COPY_MAX_BYTES - 10)]);
    for (let i = 0; i < 7; i++) await rememberRecent(store, { name: `p${i}.dxf`, how: 'downloaded', bytes: chunk }, { now: 10 + i });
    const rows = sortRecent(await store.all());
    const copied = rows.filter((e) => e.copy);
    expect(copied.reduce((n, e) => n + (e.copy?.size ?? 0), 0)).toBeLessThanOrEqual(COPIES_MAX_BYTES);
    expect(copied[0].name).toBe('p6.dxf');
    expect(rows.find((e) => e.name === 'p0.dxf')?.copy).toBeUndefined();
    expect(rows.find((e) => e.name === 'p0.dxf')).toBeDefined();
  });

  it('never lets an older file replace the newer copy Desk2D saved under the same name', async () => {
    const store = memoryBackend();
    await rememberRecent(store, { name: 'Çizim1.f2d', how: 'downloaded', bytes: blob('two holes'), hash: 'new' }, { now: 10_000 });
    const opened = await rememberRecent(store, { name: 'Çizim1.f2d', how: 'opened', bytes: blob('one hole'), hash: 'old', fileTime: 5_000 },
      { now: 20_000 });
    expect(opened.newer?.hash).toBe('new');
    expect(await (store.rows.get(opened.newer!.id)!.copy as Blob).text()).toBe('two holes');
    // The same bytes, or a file at least as new, is simply remembered.
    const same = await rememberRecent(store, { name: 'Çizim1.f2d', how: 'opened', bytes: blob('two holes'), hash: 'new', fileTime: 10_000 },
      { now: 30_000 });
    expect(same.newer).toBeUndefined();
    const newerOnDisk = await rememberRecent(store, { name: 'Çizim1.f2d', how: 'opened', bytes: blob('three'), hash: 'h3', fileTime: 40_000 },
      { now: 40_000 });
    expect(newerOnDisk.newer).toBeUndefined();
    expect(await (newerOnDisk.entry!.copy as Blob).text()).toBe('three');
  });

  it('opening from the list keeps the line\'s handle and copy and moves it to the top', async () => {
    const store = memoryBackend();
    const handle = { name: 'a.dxf', isSameEntry: async (o: unknown) => o === handle } as unknown as FileSystemFileHandle;
    const first = await rememberRecent(store, { name: 'a.dxf', how: 'picked', handle, bytes: blob('a') }, { now: 1 });
    await rememberRecent(store, { name: 'b.dxf', how: 'downloaded', bytes: blob('b') }, { now: 2 });
    await rememberRecent(store, { name: 'a.dxf', how: 'opened', fromEntry: first.entry!.id }, { now: 3 });
    const top = sortRecent(await store.all())[0];
    expect(top.name).toBe('a.dxf');
    expect(top.handle).toBe(handle);
    expect(top.how).toBe('picked');
    expect(await top.copy!.text()).toBe('a');
  });

  it('opens the file itself in one click, asks for permission in the click, and never silently falls back', async () => {
    const file = new File(['disk'], 'plan.dxf');
    const requestPermission = vi.fn(async () => 'granted' as PermissionState);
    const handle = { queryPermission: async () => 'prompt', requestPermission, getFile: async () => file };
    const entry: RecentEntry = { id: '1', kind: 'drawing', name: 'plan.dxf', at: 1, how: 'opened',
      handle: handle as unknown as FileSystemFileHandle, copy: blob('copy'), copyAt: 1 };
    expect(await readRecent(entry)).toEqual({ kind: 'file', file });
    expect(requestPermission).toHaveBeenCalledOnce();

    const gone = { ...entry, handle: { queryPermission: async () => 'granted', getFile: async () => {
      throw Object.assign(new Error('gone'), { name: 'NotFoundError' });
    } } as unknown as FileSystemFileHandle };
    expect(await readRecent(gone)).toEqual({ kind: 'missing', copyAt: 1 });

    const refused = { ...entry, handle: { queryPermission: async () => 'prompt', requestPermission: async () => 'denied' } as unknown as FileSystemFileHandle };
    expect(await readRecent(refused)).toEqual({ kind: 'denied', copyAt: 1 });

    const noHandle: RecentEntry = { id: '2', kind: 'drawing', name: 'd.f2d', at: 1, how: 'downloaded', copy: blob('local'), copyAt: 7 };
    const read = await readRecent(noHandle);
    expect(read.kind).toBe('copy');
    expect(read.kind === 'copy' && await read.file.text()).toBe('local');
    expect(read.kind === 'copy' && read.file.lastModified).toBe(7);
  });

  it('sends nothing over the network', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const store = memoryBackend();
      await rememberRecent(store, { name: 'x.f2d', how: 'downloaded', bytes: blob('x') }, { now: 1 });
      await store.clear();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
