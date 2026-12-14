import type { TauriInvokeFn } from './appPreferences';
import { DxfImportCancelledError } from '../dxf/parser';

/** A native file-association request. Only the desktop host knows the path. */
export interface DesktopDxf {
  name: string;
  size: number;
  token: number;
  invoke: TauriInvokeFn;
}

export async function readDxfFile(
  file: File | DesktopDxf, signal: AbortSignal, onRead: (percent: number) => void,
): Promise<ArrayBuffer> {
  if (signal.aborted) throw new DxfImportCancelledError();
  if (!('token' in file)) {
    const reader = new FileReader();
    const cancel = () => reader.abort();
    signal.addEventListener('abort', cancel, {once: true});
    try {
      return await new Promise<ArrayBuffer>((resolve, reject) => {
        reader.onprogress = e => { if (e.lengthComputable && e.total) onRead(Math.floor(100 * e.loaded / e.total)); };
        reader.onerror = () => reject(reader.error ?? new Error('Could not read drawing'));
        reader.onabort = () => reject(new DxfImportCancelledError());
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.readAsArrayBuffer(file);
      });
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }
  const buffer = new ArrayBuffer(file.size);
  const bytes = new Uint8Array(buffer);
  let offset = 0;
  while (offset < bytes.length) {
    if (signal.aborted) throw new DxfImportCancelledError();
    const chunk = await file.invoke('read_pending_dxf', {token: file.token});
    if (signal.aborted) throw new DxfImportCancelledError();
    if (!(chunk instanceof ArrayBuffer) || !chunk.byteLength || chunk.byteLength > bytes.length - offset) {
      throw new Error('Invalid drawing data from desktop');
    }
    bytes.set(new Uint8Array(chunk), offset);
    offset += chunk.byteLength;
    onRead(Math.floor(100 * offset / bytes.length));
  }
  return buffer;
}
