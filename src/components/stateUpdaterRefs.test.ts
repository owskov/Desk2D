import { describe, expect, it } from 'vitest';
import * as ts from 'typescript';

// React runs a state updater `setX((prev) => …)` later, when it renders, not when setX is called.
// A ref read inside that function therefore sees whatever the ref holds at render time. The paper
// pan crashed the whole canvas this way: the mouse was released (paperPanState.current = null)
// before React ran the setPaperView updater, which then read `.startPanX` of null.
// Read the ref before calling the setter and pass plain values in. Assigning a ref (`ref.current = x`)
// is not a read and stays allowed.

const SOURCES = import.meta.glob(['/src/**/*.ts', '/src/**/*.tsx', '!/src/**/*.test.ts', '!/src/**/*.d.ts'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

export interface RefReadInUpdater {
  file: string;
  line: number;
  setter: string;
  ref: string;
}

function isAssignmentTarget(node: ts.PropertyAccessExpression): boolean {
  const parent = node.parent;
  return (
    ts.isBinaryExpression(parent) &&
    parent.left === node &&
    parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
    parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
    // `ref.current = x` writes; `ref.current += x` also reads.
    parent.operatorToken.kind === ts.SyntaxKind.EqualsToken
  );
}

/** Names bound as the setter of `useState` / `React.useState` in this file. */
function stateSetters(sf: ts.SourceFile): Set<string> {
  const setters = new Set<string>();
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isArrayBindingPattern(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer)
    ) {
      const callee = node.initializer.expression;
      const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : '';
      const setter = node.name.elements[1];
      if (name === 'useState' && setter && ts.isBindingElement(setter) && ts.isIdentifier(setter.name)) {
        setters.add(setter.name.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return setters;
}

export function findRefReadsInUpdaters(file: string, source: string): RefReadInUpdater[] {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const setters = stateSetters(sf);
  const found: RefReadInUpdater[] = [];
  if (setters.size === 0) return found;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && setters.has(node.expression.text)) {
      const updater = node.arguments[0];
      if (updater && (ts.isArrowFunction(updater) || ts.isFunctionExpression(updater))) {
        const inner = (n: ts.Node) => {
          if (ts.isPropertyAccessExpression(n) && n.name.text === 'current' && !isAssignmentTarget(n)) {
            found.push({
              file,
              line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1,
              setter: (node.expression as ts.Identifier).text,
              ref: n.expression.getText(sf),
            });
          }
          ts.forEachChild(n, inner);
        };
        inner(updater.body);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

describe('refs are read before a state updater, not inside it', () => {
  it('finds the paper-pan crash pattern', () => {
    const src = `
      const [paperView, setPaperView] = useState({ panX: 0, panY: 0 });
      setPaperView((prev) => ({ ...prev, panX: paperPanState.current!.startPanX + 1 }));
      setPaperView((prev) => { panRef.current = null; return prev; });
    `;
    expect(findRefReadsInUpdaters('x.tsx', src)).toEqual([
      { file: 'x.tsx', line: 3, setter: 'setPaperView', ref: 'paperPanState' },
    ]);
  });

  it('src/ has no ref reads inside state updaters', () => {
    const files = Object.keys(SOURCES);
    expect(files.length).toBeGreaterThan(100);
    const found = files.flatMap((file) => findRefReadsInUpdaters(file, SOURCES[file]));
    expect(found.map((f) => `${f.file}:${f.line} ${f.setter} reads ${f.ref}.current`)).toEqual([]);
  });
});
