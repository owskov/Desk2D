import { describe, expect, it, vi } from 'vitest';
import { readDxfFile, type DesktopDxf } from './dxfFileRead';
import { DxfImportCancelledError } from '../dxf/parser';

function source(invoke: DesktopDxf['invoke']): DesktopDxf {
  return { name: 'sample.dxf', size: 5, token: 42, invoke };
}

describe('desktop DXF transfer', () => {
  it('assembles binary chunks and reports actual bytes, including the short last chunk', async () => {
    const invoke = vi.fn().mockResolvedValueOnce(Uint8Array.of(0, 1, 2).buffer)
      .mockResolvedValueOnce(Uint8Array.of(3, 255).buffer);
    const progress: number[] = [];
    const data = await readDxfFile(source(invoke), new AbortController().signal, p => progress.push(p));
    expect(new Uint8Array(data)).toEqual(Uint8Array.of(0, 1, 2, 3, 255));
    expect(progress).toEqual([60, 100]);
    expect(invoke).toHaveBeenCalledWith('read_pending_dxf', { token: 42 });
  });

  it('discards the pending chunk when cancelled and requests no further bytes', async () => {
    const controller = new AbortController();
    const invoke = vi.fn(async () => {
      controller.abort();
      return new ArrayBuffer(3);
    });
    const report = vi.fn();
    await expect(readDxfFile(source(invoke), controller.signal, report)).rejects.toBeInstanceOf(DxfImportCancelledError);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(report).not.toHaveBeenCalled();
  });

  it.each([0, 6])('rejects invalid chunk length %i without passing incomplete bytes to the parser', async length => {
    const file = source(async () => new ArrayBuffer(length));
    await expect(readDxfFile(file, new AbortController().signal, vi.fn())).rejects.toThrow('Invalid drawing data');
  });
});
