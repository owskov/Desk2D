import { describe, expect, it, vi } from 'vitest';
import { downloadBlobFile, uint8ArrayToBase64 } from './fileDownload';

describe('fileDownload cross-platform save helper', () => {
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

  it('uses Tauri save_exported_file IPC when running inside desktop app', async () => {
    const invoke = vi.fn().mockResolvedValue({
      saved: true,
      cancelled: false,
      path: '/Users/demo/plan.dxf',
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
      path: '/Users/demo/plan.dxf',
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

  it('falls back cleanly to browser download when Tauri IPC throws', async () => {
    const invoke = vi.fn().mockRejectedValue(new Error('unknown command'));
    const fakeWin = { __TAURI_INTERNALS__: { invoke } };
    const blob = new Blob(['fallback'], { type: 'text/plain' });

    const res = await downloadBlobFile(blob, 'fallback.f2d', { win: fakeWin });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(res.via).toBe('browser');
  });
});
