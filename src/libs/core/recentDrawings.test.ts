import { describe, expect, it, vi } from 'vitest';
import { deserializeProject, serializeProject } from '../export/projectIO';
import { createBlankDocument, type LineEntity } from './types';
import { fileFingerprint } from './duplicateOpen';
import {
  COPIES_MAX_BYTES,
  COPY_MAX_BYTES,
  RECENT_MAX,
  STORAGE_RESERVE_BYTES,
  copyFits,
  copyFileOf,
  createIdbRecentBackend,
  findSameRecent,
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

  describe('opening another version', () => {
    const name = 'Plate.f2d';
    const handleFor = (file: File) => ({
      name, isSameEntry: async (other: FileSystemFileHandle) => await other.getFile() === file,
      getFile: async () => file, createWritable: vi.fn(),
    }) as unknown as FileSystemFileHandle;

    it.each(['download', 'same handle', 'recent handle', 'file input'] as const)(
      'offers the saved bytes without writing either version (%s)', async (via) => {
        const store = memoryBackend();
        const disk = new File(['one'], name, { lastModified: 7999 });
        const handle = handleFor(disk);
        const saved = await rememberRecent(store, {
          name, how: via === 'download' ? 'downloaded' : 'picked', bytes: blob('two'), hash: 'new',
          handle: via === 'download' ? undefined : handleFor(disk),
        }, { now: 10_000 });
        const put = vi.spyOn(store, 'put');
        const result = await rememberRecent(store, {
          name, how: via === 'recent handle' ? 'picked' : 'opened', bytes: disk, hash: 'old',
          handle: via === 'file input' ? undefined : handle, fileTime: disk.lastModified,
        });
        expect(result.newer).toBe(saved.entry);
        expect(put).not.toHaveBeenCalled();
        expect(await copyFileOf(result.newer!)!.text()).toBe('two');
        expect(await (await handle.getFile()).text()).toBe('one');
        expect(handle.createWritable).not.toHaveBeenCalled();
      });

    it.each([
      { fileTime: 8000, hash: 'different' }, { fileTime: 10_000, hash: 'different' },
      { fileTime: 5000, hash: null }, { fileTime: undefined, hash: 'different' },
    ])('preserves uncertain versions without calling one newer (%o)', async ({ fileTime, hash }) => {
      const store = memoryBackend();
      const saved = await rememberRecent(store, { name, how: 'downloaded', bytes: blob('two'), hash: 'new' }, { now: 10_000 });
      const result = await rememberRecent(store, { name, how: 'opened', bytes: blob('one'), fileTime, hash });
      expect(result.newer).toBeUndefined();
      expect(await store.all()).toEqual([saved.entry]);
    });

    it('saves and reopens both F2D drawings with their original line endpoints', async () => {
      const store = memoryBackend();
      const doc = createBlankDocument('Plate');
      const line = (x: number): LineEntity => ({
        id: 'line' + x, type: 'line', layer: '0', color: 'BYLAYER', linetype: 'BYLAYER',
        ltscale: 1, lineweight: -1, p1: { x, y: 0 }, p2: { x: x + 40, y: 0 },
      });
      doc.entities = [line(0)];
      const old = new File([serializeProject(doc)], name, { lastModified: 1000 });
      doc.entities.push(line(100));
      const saved = blob(serializeProject(doc));
      const handle = handleFor(old);
      await rememberRecent(store, { name, how: 'downloaded', bytes: saved, hash: await fileFingerprint(saved) }, { now: 10_000 });
      const result = await rememberRecent(store, {
        name, how: 'opened', bytes: old, fileTime: old.lastModified, handle, hash: await fileFingerprint(old),
      });
      expect(result.newer).toBeDefined();
      const versions = [await handle.getFile(), copyFileOf(result.newer!)!];
      for (const [i, file] of versions.entries()) {
        const bytes = blob(serializeProject(deserializeProject(await file.text())));
        await rememberRecent(store, { name: 'copy-' + i + '.f2d', how: 'downloaded', bytes, hash: await fileFingerprint(bytes) });
      }
      for (const [i, file] of versions.entries()) {
        const row = (await store.all()).find(e => e.name === 'copy-' + i + '.f2d')!;
        const read = await readRecent(row);
        expect(read.kind).toBe('copy');
        if (read.kind !== 'copy') throw Error('Missing local copy');
        const geometry = (text: string) => deserializeProject(text).entities.map(e => e.type === 'line' && [e.p1, e.p2]);
        const expected = doc.entities.slice(0, i + 1).map(e => e.type === 'line' && [e.p1, e.p2]);
        expect(geometry(await read.file.text())).toEqual(expected);
        expect(geometry(await file.text())).toEqual(expected);
      }
    });

    it('refreshes an opened file when the same handle returns a later edit within two seconds', async () => {
      const store = memoryBackend();
      const handle = handleFor(new File(['edited'], name));
      for (const [fileTime, hash] of [[1000, 'original'], [1100, 'edited']] as const) {
        await rememberRecent(store, { name, how: 'opened', bytes: blob(hash), hash, handle, fileTime }, { now: fileTime + 250 });
      }
      const rows = await store.all();
      expect(rows).toHaveLength(1);
      expect(await copyFileOf(rows[0])!.text()).toBe('edited');
    });

    it('does not backdate the saved bytes when an identical older file is opened first', async () => {
      const store = memoryBackend();
      const handle = handleFor(new File(['same'], name));
      await rememberRecent(store, { name, how: 'downloaded', bytes: blob('same'), hash: 'same' }, { now: 10_000 });
      const same = await rememberRecent(store, { name, how: 'opened', handle, bytes: blob('same'), hash: 'same', fileTime: 1000 });
      expect(same.newer).toBeUndefined();
      const other = await rememberRecent(store, { name, how: 'opened', handle, bytes: blob('other'), hash: 'other', fileTime: 2000 });
      expect(other.newer?.hash).toBe('same');
    });

    it('keeps distinct same-name handles separate and prefers identity to a name match', async () => {
      const store = memoryBackend();
      const one = new File(['one'], name);
      const two = new File(['two'], name);
      for (const file of [one, two]) {
        const result = await rememberRecent(store, { name, how: 'opened', bytes: file,
          hash: await file.text(), handle: handleFor(file), fileTime: 1000 });
        expect(result.newer).toBeUndefined();
      }
      const rows = await store.all();
      expect(rows).toHaveLength(2);
      const download = { ...rows[0], handle: undefined, id: 'download' };
      expect(await findSameRecent([download, ...rows], 'drawing', name, handleFor(two))).toBe(rows[1]);
      for (const [index, row] of rows.entries()) {
        const read = await readRecent(row);
        expect(read.kind === 'file' && await read.file.text()).toBe(['one', 'two'][index]);
      }
    });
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

  it('keeps the name and leaves no unhandled error when the browser refuses a file copy (WebKit private window)', async () => {
    // The browser reports the refused request first and then ends the transaction without an error of its own.
    const rows = new Map<string, RecentEntry>();
    const transaction = () => {
      const tx: Record<string, unknown> = { error: null };
      const fire = (on: string) => (tx[on] as (() => void) | undefined)?.();
      const request = (work: () => unknown, refuse = false) => {
        const req: Record<string, unknown> = { error: null };
        setTimeout(() => {
          if (refuse) {
            req.error = new Error('BlobURLs are not yet supported');
            (req.onerror as () => void)();
            setTimeout(() => fire('onabort'), 0);
          } else {
            req.result = work();
            (req.onsuccess as () => void)();
            setTimeout(() => fire('oncomplete'), 0);
          }
        }, 0);
        return req;
      };
      tx.objectStore = () => ({
        getAll: () => request(() => [...rows.values()]),
        put: (e: RecentEntry) => request(() => { rows.set(e.id, e); return e.id; }, Boolean(e.copy)),
      });
      return tx;
    };
    const factory = {
      open: () => {
        const req: Record<string, unknown> = { result: { transaction } };
        setTimeout(() => (req.onsuccess as () => void)(), 0);
        return req;
      },
    } as unknown as IDBFactory;
    const unhandled = vi.fn();
    const proc = (globalThis as unknown as { process: { on(e: string, f: () => void): void; off(e: string, f: () => void): void } }).process;
    proc.on('unhandledRejection', unhandled);
    try {
      const store = createIdbRecentBackend(factory);
      await rememberRecent(store, { name: 'plan.f2d', how: 'downloaded', bytes: blob('x') }, { now: 5 });
      await new Promise((resolve) => setTimeout(resolve, 20));
      const [kept] = await store.all();
      expect(kept).toMatchObject({ name: 'plan.f2d', at: 5 });
      expect(kept.copy).toBeUndefined();
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      proc.off('unhandledRejection', unhandled);
    }
  });
});
