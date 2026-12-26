// script-svar-01 point 5 (#252): 12,5 typed in the SKETCHDIM value box asks the comma question the first time, as the
// command line does. A bypass that sent the box straight to the command runner skipped the question (Suite 08
// sketch_dimensions "Comma question by keyboard"). The box must go through the canvas input, which asks.
import { beforeAll, describe, expect, it } from 'vitest';

let app = '';
let canvas = '';
beforeAll(async () => {
  const fsModule = 'node:fs'; // node-only module, kept out of the browser type set
  const { readFileSync } = (await import(/* @vite-ignore */ fsModule)) as {
    readFileSync: (file: URL, encoding: 'utf8') => string;
  };
  app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8');
  canvas = readFileSync(new URL('./components/CadCanvas.tsx', import.meta.url), 'utf8');
});

describe('SKETCHDIM value box and the comma question', () => {
  it('the box submits through onCommandInput, the input that asks about a comma', () => {
    const at = canvas.indexOf('testId="sketch-dim-place-box"');
    expect(at).toBeGreaterThan(0);
    const box = canvas.slice(canvas.lastIndexOf('<', canvas.lastIndexOf('onSubmit=', at)), at);
    expect(box).toContain('onSubmit={(v, edited) => onCommandInput?.(edited ? v : \'\')}');
    expect(box).toContain("onCancel={() => onCommandInput?.('REPICK')}");
  });

  it('App gives the canvas the typed input that asks, and no way around it', () => {
    expect(app).toContain('onCommandInput={handleTypedCanvasInput}');
    expect(app).not.toMatch(/onSketchDim\w*Input=\{handleCliSubmit\}/);
    expect(canvas).not.toContain('onSketchDimPlaceInput');
  });
});
