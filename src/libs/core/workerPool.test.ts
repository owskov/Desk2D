import { afterEach, describe, expect, it } from 'vitest';
import { detectHardwareCapabilities } from './workerPool';

type Globals = { document?: unknown; WebGL2RenderingContext?: unknown };
const g = globalThis as unknown as Globals;
const saved = { document: g.document, WebGL2RenderingContext: g.WebGL2RenderingContext };

function installFakeDom() {
  const getContextCalls: string[] = [];
  g.document = {
    createElement: (tag: string) => ({
      tagName: tag.toUpperCase(),
      getContext: (type: string) => {
        getContextCalls.push(type);
        return {};
      },
    }),
  };
  return getContextCalls;
}

afterEach(() => {
  g.document = saved.document;
  g.WebGL2RenderingContext = saved.WebGL2RenderingContext;
});

describe('detectHardwareCapabilities', () => {
  it('never creates a WebGL context (WebKit logs "WebGL: context lost." when the GPU drops it)', () => {
    const getContextCalls = installFakeDom();
    g.WebGL2RenderingContext = function WebGL2RenderingContext() {};

    const hw = detectHardwareCapabilities();

    expect(getContextCalls).toEqual([]);
    expect(hw.webgl2Supported).toBe(true);
  });

  it('reports no WebGL2 when the browser does not expose it', () => {
    const getContextCalls = installFakeDom();
    delete g.WebGL2RenderingContext;

    const hw = detectHardwareCapabilities();

    expect(getContextCalls).toEqual([]);
    expect(hw.webgl2Supported).toBe(false);
  });
});
