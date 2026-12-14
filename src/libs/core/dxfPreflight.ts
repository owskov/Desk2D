import { getTauriInvoke } from './appPreferences';
import { IMPORT_APPLY_HEAP_FRACTION, readJsHeapUsage, relieveJsHeap, SMALL_IMPORT_MAX_BYTES } from './memoryGuard';

export const DXF_CONFIRM_BYTES = 1024 ** 3;
// The reader still needs one contiguous buffer. Stay below the signed 32-bit boundary
// on all entry paths, including native file associations (pending_dxf.rs).
export const DXF_BUFFER_LIMIT = 2 * DXF_CONFIRM_BYTES;
export type DxfDecision = 'open' | 'confirm' | 'memory' | 'limit';

export function assessDxf(size: number, available: number | null, heap: ReturnType<typeof readJsHeapUsage>): DxfDecision {
  if (size >= DXF_BUFFER_LIMIT) return 'limit';
  if (size <= SMALL_IMPORT_MAX_BYTES) return 'open';
  // Estimate only. Allow for the input buffer, decoded geometry, scene index and OS headroom.
  // The byte buffer is external to the JS heap. Keep the parser and first-render guards too:
  // two files of equal size may expand into very different numbers of objects.
  if (available !== null && available < size * 4 + 512 * 1024 ** 2) return 'memory';
  if (heap && heap.jsHeapSizeLimit * IMPORT_APPLY_HEAP_FRACTION - heap.usedJSHeapSize < size * 1.5) return 'memory';
  return size > DXF_CONFIRM_BYTES ? 'confirm' : 'open';
}

async function checkMemory(size: number): Promise<DxfDecision> {
  const invoke = getTauriInvoke();
  const lowHeap = () => assessDxf(size, null, readJsHeapUsage()) === 'memory';
  if (invoke && lowHeap()) await relieveJsHeap(lowHeap, { invoke });
  const available = await invoke?.('available_import_memory').catch(() => null);
  return assessDxf(size, typeof available === 'number' ? available : null, readJsHeapUsage());
}

export type DxfPrompt = (reason: Exclude<DxfDecision, 'open'>) => Promise<boolean>;

export async function allowDxfOpen(size: number, prompt: DxfPrompt, check = checkMemory): Promise<boolean> {
  if (size <= SMALL_IMPORT_MAX_BYTES) return true;
  let decision = size >= DXF_BUFFER_LIMIT ? 'limit' : await check(size);
  if (decision === 'confirm') {
    if (!await prompt('confirm')) return false;
    // The question may have been on screen for minutes. Check again before allocating.
    decision = await check(size);
  }
  if (decision === 'memory' || decision === 'limit') {
    await prompt(decision);
    return false;
  }
  return true;
}
