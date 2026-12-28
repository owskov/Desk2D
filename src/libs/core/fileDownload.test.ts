import { describe, expect, it, vi } from 'vitest';
import { bindOpenedDrawing, basenameFromPath, downloadBlobFile, fileSaveOrigin, refreshSaveBinding, type SaveOrigin, uint8ArrayToBase64 } from './fileDownload';
import { extractDroppedFiles } from './appPreferences';
import * as recent from './recentDrawings';

describe('fileDownload cross-platform save helper', () => {
  it('has committed the local copy when a download can trigger an immediate reload', async () => {
    const events: string[] = [];
    let committed = 'one line';
    const click = () => events.push('download sees ' + committed);
    const anchor = { click };
    const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:plate');
    vi.stubGlobal('document', { createElement: () => anchor, body: { appendChild() {}, removeChild() {} } });
    vi.stubGlobal('window', { indexedDB: {}, setTimeout: vi.fn() });
    let begin!: () => void, finish!: () => void;
    const started = new Promise<void>(resolve => { begin = resolve; });
    const writing = new Promise<void>(resolve => { finish = resolve; });
    const store = vi.spyOn(recent, 'rememberRecentDrawing').mockImplementation(async input => {
      events.push('write started');
      begin();
      await writing;
      committed = await input.bytes!.text();
      events.push('write committed');
      return {};
    });
    try {
      const saving = downloadBlobFile(new Blob(['two lines']), 'Plate.f2d');
      await started;
      expect(committed).toBe('one line');
      finish();
      await saving;
      await store.mock.results[0].value;
      expect(events).toEqual(['write started', 'write committed', 'download sees two lines']);
      expect(store).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'Plate.f2d', how: 'downloaded' }));
    } finally {
      finish();
      url.mockRestore();
      store.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('still downloads when local storage fails and skips Recents for unrelated formats', async () => {
    const click = vi.fn();
    const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:plate');
    vi.stubGlobal('document', { createElement: () => ({ click }), body: { appendChild() {}, removeChild() {} } });
    vi.stubGlobal('window', { indexedDB: {}, setTimeout: vi.fn() });
    const store = vi.spyOn(recent, 'rememberRecentDrawing').mockRejectedValue(new Error('blocked'));
    try {
      for (const name of ['Plate.f2d', 'Plate.pdf']) {
        expect(await downloadBlobFile(new Blob(['content']), name)).toMatchObject({ via: 'browser', saved: true });
      }
      expect(click).toHaveBeenCalledTimes(2);
      await vi.waitFor(() => expect(store).toHaveBeenCalledOnce());
    } finally {
      url.mockRestore();
      store.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('protects existing drawings even when the picker returns the original for a static copy', async () => {
    const abort = vi.fn().mockResolvedValue(undefined);
    const close = vi.fn();
    const write = vi.fn();
    const getFile = vi.fn().mockResolvedValue({ size: 12 });
    const picked = { name: 'Plate.dxf', getFile, createWritable: vi.fn(async () => ({ write, close, abort })) };
    const win = { showSaveFilePicker: vi.fn().mockResolvedValue(picked) };
    const origin = { choose: true, copy: true, protectExisting: true };
    const save = () => downloadBlobFile(new Blob(['static']), picked.name, { win, origin });
    expect(await save()).toMatchObject({ saved: false, error: expect.stringContaining('Choose a new file name') });
    expect(picked.createWritable).not.toHaveBeenCalled();
    getFile.mockResolvedValueOnce({ size: 0 });
    expect(await save()).toMatchObject({ saved: false });
    expect(abort).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    getFile.mockResolvedValue({ size: 0 });
    expect(await save()).toMatchObject({ saved: true });
    expect(close).toHaveBeenCalledOnce();
  });

  it('never replaces a protected original DWG, even with a save that loses nothing, and binds the new file', async () => {
    const writer = () => ({ write: vi.fn(), close: vi.fn(), abort: vi.fn().mockResolvedValue(undefined) });
    const original = { kind: 'file', name: 'Plate.dwg', getFile: vi.fn().mockResolvedValue({ size: 900, lastModified: 1 }),
      createWritable: vi.fn(async () => writer()) } as any;
    original.isSameEntry = vi.fn(async (other: unknown) => other === original);
    // A new file is empty until written (both checks before close), then holds the drawing.
    const fresh = { kind: 'file', name: 'Plate-2000.dwg', getFile: vi.fn().mockResolvedValueOnce({ size: 0, lastModified: 2 })
      .mockResolvedValueOnce({ size: 0, lastModified: 2 }).mockResolvedValue({ size: 4, lastModified: 2 }),
      createWritable: vi.fn(async () => writer()), isSameEntry: vi.fn(async () => false) } as any;
    // Opened from a DWG 2018 file: the R2000 save is a full copy of what Desk2D shows, but the original stays.
    const origin: SaveOrigin = { handle: Promise.resolve(original), protectExisting: true, copy: false };
    const picker = vi.fn().mockResolvedValueOnce(original).mockResolvedValueOnce(fresh);
    const save = () => downloadBlobFile(new Blob(['dwg!']), 'Plate.dwg', { win: { showSaveFilePicker: picker }, origin });
    expect(await save()).toMatchObject({ saved: false, error: expect.stringContaining('original drawing is protected') });
    expect(original.createWritable).not.toHaveBeenCalled();
    expect(await save()).toMatchObject({ saved: true, via: 'picker', path: 'Plate-2000.dwg' });
    expect(origin.protectExisting).toBe(false);
    expect(origin.destination).toMatchObject({ file: fresh, name: 'Plate-2000.dwg' });
  });

  it('never replaces any existing file for a protected DWG opened without a file handle (Open button)', async () => {
    // Without a handle the original cannot be told apart from another file, so only a new file is accepted.
    const writer = { write: vi.fn(), close: vi.fn(), abort: vi.fn().mockResolvedValue(undefined) };
    const existing = { kind: 'file', name: 'Plate.dwg', getFile: vi.fn().mockResolvedValue({ size: 900, lastModified: 1 }),
      createWritable: vi.fn(async () => writer) } as any;
    for (const origin of [{ protectExisting: true, choose: true, copy: false },
      { protectExisting: true, choose: true, copy: true, replaceOwn: true }] as SaveOrigin[]) {
      const res = await downloadBlobFile(new Blob(['dwg!']), 'Plate.dwg', { win: { showSaveFilePicker: async () => existing }, origin });
      expect(res).toMatchObject({ saved: false, error: expect.stringContaining('original drawing is protected') });
      expect(origin.protectExisting).toBe(true);
    }
    expect(existing.createWritable).not.toHaveBeenCalled();
  });

  it('lets a DWG the user agreed to replace its own file, binding a first one to a new file only', async () => {
    // Desktop: first save goes to a new file and is remembered; the next replaces exactly that file.
    const invoke = vi.fn().mockResolvedValue({ saved: true, path: 'Folder/Plate.dwg' });
    const win = { __TAURI_INTERNALS__: { invoke } };
    const first: SaveOrigin = { copy: true, replaceOwn: true, protectExisting: true, choose: true };
    expect(await downloadBlobFile(new Blob(['a']), 'Plate.dwg', { win, origin: first })).toMatchObject({ saved: true });
    const firstArgs = invoke.mock.calls[0][1];
    expect(firstArgs).toMatchObject({ newFileOnly: true });
    expect(firstArgs.saveCopy).toBeUndefined();
    expect(first.destination).toEqual({ key: firstArgs.rememberKey, name: 'Plate.dwg' });
    const again: SaveOrigin = { copy: true, replaceOwn: true, destination: first.destination };
    expect(await downloadBlobFile(new Blob(['ab']), 'Plate.dwg', { win, origin: again, direct: true })).toMatchObject({ saved: true });
    expect(invoke.mock.calls[1][1]).toMatchObject({ directKey: firstArgs.rememberKey });
    expect(invoke.mock.calls[1][1].saveCopy).toBeUndefined();
    // An ordinary lossy copy still never takes the drawing's file.
    await downloadBlobFile(new Blob(['c']), 'Plate.dwg', { win, origin: { copy: true, destination: first.destination }, direct: true });
    expect(invoke.mock.calls[2][1]).toMatchObject({ saveCopy: true });
    expect(invoke.mock.calls[2][1].directKey).toBeUndefined();

    // Browser: the bound file is written again without a picker, and the binding follows its new size.
    let size = 3;
    // As in a browser, the new contents reach the file when the writer closes.
    const writer = { write: vi.fn(), close: vi.fn(() => { size = 5; }), abort: vi.fn() };
    const file = { name: 'Plate.dwg', getFile: vi.fn(async () => ({ size, lastModified: size })),
      createWritable: vi.fn(async () => writer) } as any;
    const picker = vi.fn();
    const own: SaveOrigin = { copy: true, replaceOwn: true, destination: { file, name: 'Plate.dwg', size: 3, modified: 3 } };
    expect(await downloadBlobFile(new Blob(['lossy']), 'Plate.dwg', { win: { showSaveFilePicker: picker }, origin: own, direct: true }))
      .toMatchObject({ saved: true, via: 'picker' });
    expect(picker).not.toHaveBeenCalled();
    expect(own.destination).toMatchObject({ file, size: 5, modified: 5 });
  });

  it('keeps the original binding on cancelled and completed F2D copies, without retrying cancellation', async () => {
    const blob = new Blob(['drawing']);
    const source = { name: 'part.dxf' };
    const origin = { choose: true, copy: true, destination: source };
    const writer = { write: vi.fn(), close: vi.fn() };
    const picker = vi.fn()
      .mockRejectedValueOnce(new DOMException('Cancel', 'AbortError'))
      .mockResolvedValueOnce({ name: 'copy.f2d', createWritable: async () => writer });
    const saveCopy = () => downloadBlobFile(blob, 'part.f2d', { win: { showSaveFilePicker: picker }, origin });

    expect(await saveCopy()).toEqual({ saved: false, cancelled: true, via: 'picker' });
    expect(picker).toHaveBeenCalledTimes(1);
    expect(writer.write).not.toHaveBeenCalled();
    expect(origin.destination).toBe(source);

    expect(await saveCopy()).toEqual({ saved: true, cancelled: false, via: 'picker', path: 'copy.f2d' });
    expect(writer.write).toHaveBeenCalledWith(blob);
    expect(writer.close).toHaveBeenCalledOnce();
    expect(origin.destination).toBe(source);
    expect(origin).not.toHaveProperty('handle');
  });

  it('associates each dropped file with its own native picker hint, even for equal basenames', async () => {
    const invoke = vi.fn().mockResolvedValue({ cancelled: true });
    const post = vi.fn();
    const win = { __TAURI_INTERNALS__: { invoke }, chrome: { webview: { postMessageWithAdditionalObjects: post } } };
    const files = [new File(['A'], 'Part.dxf'), new File(['B'], 'Part.dxf')];
    const origins = files.map(file => fileSaveOrigin(file, undefined, win));
    expect(origins[0]?.id).toMatch(/^[a-f0-9]{32}$/);
    expect(origins[0]?.id).not.toEqual(origins[1]?.id);
    for (const i of [1, 0]) {
      expect(post).toHaveBeenNthCalledWith(i + 1, 'desk2d-origin:' + origins[i]?.id, [files[i]]);
      const saved = await downloadBlobFile(files[i], files[i].name, { win, origin: origins[i] });
      expect(saved.cancelled).toBe(true);
      expect(invoke).toHaveBeenLastCalledWith('save_exported_file', expect.objectContaining({ originId: origins[i]?.id }));
    }
  });

  it('captures browser handles during drop, keeps the origin after cancel and follows a confirmed Save As', async () => {
    const file = new File(['A'], 'Part.dxf');
    const source = { name: file.name, kind: 'file' } as FileSystemFileHandle;
    const getAsFileSystemHandle = vi.fn().mockResolvedValue(source);
    const writer = { write: vi.fn(), close: vi.fn() };
    const picked = { name: 'New.dxf', kind: 'file', createWritable: async () => writer };
    const picker = vi.fn().mockRejectedValueOnce(new DOMException('Cancel', 'AbortError')).mockResolvedValue(picked);
    const win = { showSaveFilePicker: picker };
    let origin: ReturnType<typeof fileSaveOrigin>;
    extractDroppedFiles({ items: [{ kind: 'file', getAsFile: () => file, getAsFileSystemHandle }] },
      (f, item) => { origin = fileSaveOrigin(f, item, win); });
    expect(getAsFileSystemHandle).toHaveBeenCalledOnce();
    const save = () => downloadBlobFile(file, file.name, { win, origin });
    expect(await save()).toMatchObject({ cancelled: true, saved: false });
    expect(writer.write).not.toHaveBeenCalled();
    const copy = { ...origin, copy: true };
    expect(await downloadBlobFile(file, 'Export.dxf', { win, origin: copy })).toMatchObject({ saved: true });
    expect(await copy.handle).toBe(source);
    expect(await save()).toMatchObject({ saved: true, path: picked.name });
    expect(picker).toHaveBeenLastCalledWith({ suggestedName: file.name, startIn: source });
    expect(writer.write).toHaveBeenCalledWith(file);
    expect(writer.close).toHaveBeenCalledTimes(2);
    await save();
    expect(picker).toHaveBeenLastCalledWith({ suggestedName: file.name, startIn: picked });
  });

  it('reuses only a confirmed Save As destination and stops before committing over external changes', async () => {
    let modified = 1;
    const write = vi.fn();
    const close = vi.fn();
    const abort = vi.fn().mockResolvedValue(undefined);
    const file = {
      name: 'Part.f2d', kind: 'file', getFile: async () => ({ size: 1, lastModified: modified }),
      createWritable: async () => ({ write, close, abort }),
    };
    const win = { showSaveFilePicker: vi.fn().mockResolvedValue(file) };
    const origin = { choose: true };
    const save = () => downloadBlobFile(new Blob(['a']), file.name, { win, origin, direct: true });
    expect((await save()).saved).toBe(true);
    expect((await save()).saved).toBe(true);
    expect(win.showSaveFilePicker).toHaveBeenCalledOnce();
    write.mockImplementationOnce(() => { modified++; });
    expect((await save()).saved).toBe(false);
    expect(abort).toHaveBeenCalledOnce();
    expect((await save()).saved).toBe(false);
    expect(write).toHaveBeenCalledTimes(3);
    expect(close).toHaveBeenCalledTimes(2);
  });

  it('can save again after editing during a write, without retargeting a renamed tab', async () => {
    let modified = 0;
    const picked = {
      name: 'Beam.f2d', kind: 'file', getFile: async () => ({ size: 1, lastModified: modified }),
      createWritable: async () => ({ write: vi.fn(), close: () => { modified++; } }),
    };
    const win = { showSaveFilePicker: vi.fn().mockResolvedValue(picked) };
    const snapshot = { tabId: 'b', sourceFileName: 'Beam.f2d', saveOrigin: {} as SaveOrigin };
    const save = (origin: SaveOrigin) => downloadBlobFile(new Blob(['x']), picked.name, { win, origin, direct: true });
    expect((await save(snapshot.saveOrigin)).saved).toBe(true);
    const pending = { ...snapshot.saveOrigin };
    expect((await save(pending)).saved).toBe(true);
    const edited = { ...snapshot, dirty: true, editRevision: 7 };
    refreshSaveBinding(snapshot, { ...edited, sourceFileName: 'New.f2d' }, pending, false, true, picked.name);
    expect(snapshot.saveOrigin.destination?.modified).toBe(1);
    refreshSaveBinding(snapshot, edited, pending, false, true, picked.name);
    expect(edited.dirty).toBe(true);
    expect((await save(edited.saveOrigin)).saved).toBe(true);
    expect(win.showSaveFilePicker).toHaveBeenCalledOnce();
    expect(modified).toBe(3);
  });

  it('retries an expired picker once with the prepared Blob, without retrying permission or write errors', async () => {
    const expired = new DOMException('Gesture expired', 'SecurityError');
    const blob = new Blob(['drawing']);
    const write = vi.fn();
    const picked = { name: 'Large.dxf', createWritable: vi.fn().mockResolvedValue({ write, close: vi.fn() }) };
    const picker = vi.fn().mockRejectedValueOnce(expired).mockResolvedValue(picked);
    const renewActivation = vi.fn().mockResolvedValue(true);
    const save = () => downloadBlobFile(blob, picked.name, { win: { showSaveFilePicker: picker }, direct: true, renewActivation });
    expect(await save()).toMatchObject({ saved: true, via: 'picker' });
    expect(renewActivation).toHaveBeenCalledWith(picked.name);
    expect(write).toHaveBeenCalledWith(blob);
    expect(picker).toHaveBeenCalledTimes(2);
    picked.createWritable.mockRejectedValueOnce(expired);
    expect((await save()).saved).toBe(false);
    picker.mockRejectedValueOnce(new DOMException('Denied', 'NotAllowedError'));
    expect((await save()).saved).toBe(false);
    picker.mockRejectedValueOnce(new DOMException('Cancelled', 'AbortError'));
    expect((await save()).cancelled).toBe(true);
    expect(renewActivation).toHaveBeenCalledOnce();
    picker.mockRejectedValue(expired);
    expect((await save()).saved).toBe(false);
    expect(renewActivation).toHaveBeenCalledTimes(2);
    renewActivation.mockResolvedValue(false);
    expect((await save()).cancelled).toBe(true);
    expect(picker).toHaveBeenCalledTimes(8);
    expect(write).toHaveBeenCalledOnce();
  });

  it('refreshes only the same native key after an edit during a repeat save', () => {
    const name = 'Beam.f2d';
    const initial = { name, key: 'first' };
    const snapshot = { tabId: 'b', sourceFileName: name, saveOrigin: { destination: initial } };
    const edited = { ...snapshot, dirty: true, editRevision: 7 };
    const receipt = { destination: { ...initial } };
    refreshSaveBinding(snapshot, edited, { destination: { name, key: 'other' } }, false, true, name);
    refreshSaveBinding(snapshot, { ...edited, tabId: 'c' }, receipt, false, true, name);
    refreshSaveBinding(snapshot, { ...edited, saveOrigin: {} }, receipt, false, true, name);
    expect(edited.saveOrigin.destination).toBe(initial);
    refreshSaveBinding(snapshot, edited, receipt, false, true, name);
    expect(edited.saveOrigin.destination).toBe(receipt.destination);
    expect(edited.dirty).toBe(true);
  });

  it('sends a native repeat key only for the same selected name and never for a copy', async () => {
    const invoke = vi.fn().mockResolvedValue({ saved: true, path: 'Folder/Part.f2d' });
    const win = { __TAURI_INTERNALS__: { invoke } };
    const origin = {};
    const save = (name: string, dest = origin) => downloadBlobFile(new Blob(['x']), name, { win, origin: dest, direct: true });
    await save('Part.f2d');
    const key = invoke.mock.calls[0][1].rememberKey;
    expect(key).toMatch(/^[a-f0-9]{32}$/);
    await save('Part.f2d');
    expect(invoke.mock.calls[1][1].directKey).toBe(key);
    expect(invoke.mock.calls[1][1].rememberKey).toBe(key);
    await save('Part.f2d', { ...origin, copy: true });
    await save('Other.f2d');
    for (const i of [0, 2, 3]) expect(invoke.mock.calls[i][1].directKey).toBeUndefined();
  });

  it('encodes empty, small, and multi-chunk Uint8Arrays to RFC 4648 base64 accurately', () => {
    expect(uint8ArrayToBase64(new Uint8Array())).toBe('');
    expect(uint8ArrayToBase64(new TextEncoder().encode('Desk2D CAD'))).toBe('RGVzazJEIENBRA==');

    // > 64 KiB payload to exercise chunked conversion without stack overflow
    const big = new Uint8Array(70_000);
    for (let i = 0; i < big.length; i++) big[i] = i & 0xff;
    const b64 = uint8ArrayToBase64(big);
    const bin = atob(b64);
    expect(bin.length).toBe(big.length);
    expect(bin.charCodeAt(0)).toBe(0);
    expect(bin.charCodeAt(255)).toBe(255);
    expect(bin.charCodeAt(69_999)).toBe(69_999 & 0xff);
  });

  it('extracts basenames cleanly from POSIX and Windows relative paths', () => {
    expect(basenameFromPath('exports/sub/plan.dxf')).toBe('plan.dxf');
    expect(basenameFromPath('exports\\sub\\sheet.pdf')).toBe('sheet.pdf');
    expect(basenameFromPath('single.f2d')).toBe('single.f2d');
  });

  it('uses Tauri save_exported_file IPC when running inside desktop app', async () => {
    const invoke = vi.fn().mockResolvedValue({
      saved: true,
      cancelled: false,
      path: 'exports/plan.dxf',
      bytesWritten: 9,
    });
    const fakeWin = { __TAURI_INTERNALS__: { invoke } };
    const blob = new Blob(['0\nEOF\n'], { type: 'application/dxf' });

    const res = await downloadBlobFile(blob, 'plan.dxf', { win: fakeWin });

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('save_exported_file', {
      filename: 'plan.dxf',
      dataBase64: btoa('0\nEOF\n'),
    });
    expect(res).toEqual({
      saved: true,
      cancelled: false,
      via: 'tauri',
      path: 'exports/plan.dxf',
    });
  });

  it('respects user cancellation of native Tauri Save dialog without browser fallback', async () => {
    const invoke = vi.fn().mockResolvedValue({
      saved: false,
      cancelled: true,
      bytesWritten: 0,
    });
    const fakeWin = { __TAURI_INTERNALS__: { invoke } };
    const blob = new Blob(['hello'], { type: 'text/plain' });

    const res = await downloadBlobFile(blob, 'notes.txt', { win: fakeWin });
    expect(res).toEqual({
      saved: false,
      cancelled: true,
      via: 'tauri',
    });
  });

  it('surfaces real Tauri write errors without silently reporting success', async () => {
    const invoke = vi.fn().mockRejectedValue(new Error('Failed to write destination file: disk full'));
    const fakeWin = { __TAURI_INTERNALS__: { invoke } };
    const blob = new Blob(['data'], { type: 'application/octet-stream' });

    const res = await downloadBlobFile(blob, 'drawing.f2d', { win: fakeWin });
    expect(res.saved).toBe(false);
    expect(res.cancelled).toBe(false);
    expect(res.via).toBe('tauri');
    expect(res.error).toContain('disk full');
  });

  it('falls back to browser download only for unsupported host command errors and verifies anchor click', async () => {
    const click = vi.fn();
    const appendChild = vi.fn();
    const removeChild = vi.fn();
    const createObjectURL = vi.fn(() => 'blob:mock-fallback');
    const revokeObjectURL = vi.fn();
    const fakeAnchor = { href: '', download: '', click };

    vi.stubGlobal('document', {
      createElement: vi.fn(() => fakeAnchor),
      body: { appendChild, removeChild },
    });
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;

    try {
      const invoke = vi.fn().mockRejectedValue(new Error('Command save_exported_file not found'));
      const fakeWin = { __TAURI_INTERNALS__: { invoke } };
      const blob = new Blob(['fallback'], { type: 'text/plain' });

      const res = await downloadBlobFile(blob, 'fallback.f2d', { win: fakeWin });
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(res).toEqual({ saved: true, cancelled: false, via: 'browser' });
      expect(fakeAnchor.download).toBe('fallback.f2d');
      expect(click).toHaveBeenCalledTimes(1);
      expect(appendChild).toHaveBeenCalledWith(fakeAnchor);
      expect(removeChild).toHaveBeenCalledWith(fakeAnchor);
    } finally {
      URL.createObjectURL = origCreate;
      URL.revokeObjectURL = origRevoke;
      vi.unstubAllGlobals();
    }
  });

  it('serializes concurrent native Tauri save requests so dialogs never overlap', async () => {
    const events: string[] = [];
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    let releaseFirst!: () => void;
    const firstDone = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const invoke = vi.fn(async (_cmd: string, args?: Record<string, unknown>) => {
      const name = String(args?.filename || '');
      events.push(`start:${name}`);
      if (name === 'first.dxf') {
        markFirstStarted();
        await firstDone;
      }
      events.push(`end:${name}`);
      return { saved: true, cancelled: false, path: `exports/${name}`, bytesWritten: 4 };
    });
    const fakeWin = { __TAURI_INTERNALS__: { invoke } };

    const p1 = downloadBlobFile(new Blob(['one']), 'first.dxf', { win: fakeWin });
    const p2 = downloadBlobFile(new Blob(['two']), 'second.dxf', { win: fakeWin });

    await firstStarted;
    await new Promise((r) => setTimeout(r, 10));
    expect(events).toEqual(['start:first.dxf']);

    releaseFirst();
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.saved).toBe(true);
    expect(r2.saved).toBe(true);
    expect(events).toEqual(['start:first.dxf', 'end:first.dxf', 'start:second.dxf', 'end:second.dxf']);
  });
});

it('only enables direct Ctrl+S after the host matches the exact opened bytes', async () => {
  const invoke = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce({cancelled: true});
  const win = {__TAURI_INTERNALS__: {invoke}};
  const origin: SaveOrigin = {id: 'a'.repeat(32)};
  vi.stubGlobal('window', win);
  try {
    const file = new File(['abc'], 'Part.dxf');
    await bindOpenedDrawing(origin, file.name, await file.arrayBuffer(), true);
    expect(invoke).toHaveBeenCalledWith('bind_open_drawing', {
      id: origin.id, name: file.name,
      hashes: ['ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad']
    });
    await downloadBlobFile(file, file.name, {win, origin, direct: true});
    expect(invoke).toHaveBeenLastCalledWith('save_exported_file', expect.objectContaining({directKey: origin.id}));
    await bindOpenedDrawing(origin, file.name, await file.arrayBuffer(), false);
    invoke.mockResolvedValueOnce({cancelled: true});
    await downloadBlobFile(file, file.name, {win, origin, direct: true});
    expect(invoke.mock.calls.at(-1)?.[1]).toMatchObject({newFileOnly: true});
    expect(invoke.mock.calls.at(-1)?.[1].directKey).toBeUndefined();
  } finally { vi.unstubAllGlobals(); }
});
