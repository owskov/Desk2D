import { describe, expect, it, vi } from 'vitest';
import { createBlankDocument } from '@core/index';
import { buildPrompt, startLocalSession, type Bridge } from './localSession';
import type { DesktopInvoke } from './desktopMcpHost';

const bridge = (): Bridge => {
  const tab = { tabId: 'original', doc: createBlankDocument('Test', 'mm'), editRevision: 0,
    selectedIds: new Set<string>(), mutationBlockReason: null, dirty: false, fileName: 'Test.dxf', isActive: true };
  return {
    getTab: () => tab, getActiveTab: () => tab, log: vi.fn(), onStatus: vi.fn(),
    activateTab: vi.fn(), applyDocument: vi.fn(), openTab: vi.fn(), closeTab: vi.fn(),
    markTabSaved: vi.fn(), showBatchPreview: vi.fn(), getVisibleBBox: () => null,
  };
};
const turn = { provider: 'codex' as const, model: '', effort: '', prompt: 'Count', image: null };
const opts = () => ({ bridge: bridge(), version: 'test', folder: null, writable: true, turn, event: vi.fn() });

describe('local AI panel', () => {
  it('stops during setup without sending anything to the CLI or waiting for MCP', async () => {
    let ready!: () => void;
    const invoke = vi.fn<DesktopInvoke>(async cmd => {
      if (cmd === 'local_start') await new Promise<void>(resolve => { ready = resolve; });
    });
    const options = opts();
    const session = startLocalSession({ ...options, invoke });
    const stop = session.stop();
    ready();
    await stop;
    await session.stop();
    expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(['local_start', 'local_end']);
    expect(invoke.mock.calls[0][1]).toMatchObject({ readOnly: true, folder: null });
    expect(options.event).toHaveBeenCalledTimes(1);
  });

  it('pins the tab while starting, returns a conflict to MCP and preserves final text after provider disconnect', async () => {
    const options = opts();
    const answers: string[] = [];
    const queue = [
      { kind: 'paired' },
      { kind: 'request', data: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'cad_new_drawing' } }) },
      { kind: 'disconnected' }, { kind: 'text', data: 'Stopped' }, { kind: 'done' },
    ];
    const invoke: DesktopInvoke = async (op, args) => {
      if (op === 'local_next') {
        await new Promise(resolve => setTimeout(resolve, 1));
        return queue.shift();
      }
      if (op === 'local_reply') answers.push(String(args?.line));
    };
    startLocalSession({ ...options, invoke });
    options.bridge.getActiveTab()!.editRevision++;
    await vi.waitFor(() => expect(options.event).toHaveBeenCalledWith('end', ''));
    expect(options.event).toHaveBeenCalledWith('text', 'Stopped');
    expect(JSON.parse(answers[0])).toMatchObject({ id: 1, error: { code: -32000 } });
    expect(options.bridge.openTab).not.toHaveBeenCalled();
  });

  it('reports setup failures once and never starts a provider', async () => {
    const options = opts();
    const invoke = vi.fn<DesktopInvoke>(async () => { throw new Error('Already sharing'); });
    startLocalSession({ ...options, invoke });
    await vi.waitFor(() => expect(options.event).toHaveBeenCalledWith('end', expect.stringContaining('Already sharing')));
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(options.event).toHaveBeenCalledTimes(1);
  });

  it('bounds history and makes the file scope and current message explicit', () => {
    const prompt = buildPrompt('Count parts', ['old', ...Array(8).fill('recent')], null, true);
    expect(prompt).not.toContain('"old');
    expect(prompt).toContain('No folder shared.');
    expect(prompt.endsWith('Current user message: Count parts')).toBe(true);
    expect(buildPrompt('List', [], 'parts', false)).toContain('Read only');
  });
});
