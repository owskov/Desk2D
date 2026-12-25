import { describe, expect, it } from 'vitest';
import * as ts from 'typescript';
import cadCanvasSource from './CadCanvas.tsx?raw';

interface EffectHookInfo {
  hook: 'useEffect' | 'useLayoutEffect';
  line: number;
  deps: string;
  body: string;
}

function collectEffects(source: string): EffectHookInfo[] {
  const sf = ts.createSourceFile('CadCanvas.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const out: EffectHookInfo[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text;
      if ((name === 'useEffect' || name === 'useLayoutEffect') && node.arguments.length >= 2) {
        out.push({
          hook: name,
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          body: node.arguments[0].getText(sf),
          deps: node.arguments[1].getText(sf),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

describe('CadCanvas view reset vs zoomSignal effect ordering', () => {
  it('resets paperView and paneCameras in useLayoutEffect before the zoomSignal useLayoutEffect', () => {
    const effects = collectEffects(cadCanvasSource);
    const zoomEffect = effects.find((e) => e.body.includes('lastZoomSignalRef.current'));
    expect(zoomEffect, 'zoomSignal effect must exist').toBeDefined();
    expect(zoomEffect!.hook).toBe('useLayoutEffect');

    const paperResetEffect = effects.find(
      (e) => e.deps.includes('doc.activeSpace') && e.body.includes('setPaperView({ panX: 0, panY: 0, zoom: 1 })'),
    );
    expect(paperResetEffect, 'paperView reset effect must exist').toBeDefined();
    // If zoomSignal runs in useLayoutEffect while the [doc.id, doc.activeSpace] reset runs in a
    // passive useEffect, switching from Model to a Layout and zooming to a match in the same render
    // (e.g. Find & Replace sheet jump) resets paperView back to zoom=1 after zoomSignal runs.
    expect(paperResetEffect!.hook).toBe('useLayoutEffect');
    expect(paperResetEffect!.line).toBeLessThan(zoomEffect!.line);

    const vportResetEffect = effects.find(
      (e) => e.deps.includes('doc.tiledVports') && e.body.includes('setPaneCameras'),
    );
    expect(vportResetEffect, 'tiledVports reset effect must exist').toBeDefined();
    expect(vportResetEffect!.hook).toBe('useLayoutEffect');
    expect(vportResetEffect!.line).toBeLessThan(zoomEffect!.line);
  });
});
