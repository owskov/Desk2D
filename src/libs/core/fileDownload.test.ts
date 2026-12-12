import { describe, expect, it, vi } from 'vitest';
import { basenameFromPath, downloadBlobFile, fileSaveOrigin, uint8ArrayToBase64 } from './fileDownload';
import { extractDroppedFiles } from './appPreferences';

describe('fileDownload cross-platform save helper', () => {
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
