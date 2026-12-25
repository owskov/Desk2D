import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type CadEntity } from './index';
import { buildArrayCreation, type ArrayCreation } from './arrayCreate';

// array-centrum-og-markering-01 (K2): after an array the source and the copies are not left selected, so the next
// ARRAY and a click on a new hole take only that hole. The copies are the same as before (facit F2).
describe('buildArrayCreation', () => {
  const setup = () => {
    const doc = createBlankDocument('ArraySel', 'mm');
    const hole = (id: string, x: number): CadEntity => ({ ...makeBaseProps(doc), id, type: 'circle', center: { x, y: 100 }, radius: 10 });
    const line: CadEntity = { ...makeBaseProps(doc), id: 'path', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 400, y: 0 } };
    return { ...doc, entities: [hole('A', 300), hole('B', 500), line] } as CadDocument;
  };
  const ok = (r: ReturnType<typeof buildArrayCreation>): ArrayCreation => {
    if ('error' in r) throw new Error(r.error);
    return r;
  };

  it('polar: 6 items around 230,100, nothing selected afterwards, the sources stay in the array', () => {
    const doc = setup();
    const r = ok(buildArrayCreation(doc, new Set(['A']), { kind: 'polar', center: { x: 230, y: 100 }, count: 6, fillDeg: 360, rotateItems: true }, 'arr-1'));
    expect(r.selection.size).toBe(0);
    expect(r.copies).toBe(5);
    expect(r.undoLabel).toBe('Polar Array (6 items)');
    const after = r.docPatch(doc);
    const items = after.entities.filter((e) => e.arrayMeta?.arrayId === 'arr-1');
    expect(items).toHaveLength(6);
    expect(after.entities.find((e) => e.id === 'A')?.arrayMeta?.sourceIds).toEqual(['A']);
    expect(after.entities.find((e) => e.id === 'B')?.arrayMeta).toBeUndefined();
    for (const [x, y] of [[300, 100], [265, 160.622], [195, 160.622], [160, 100], [195, 39.378], [265, 39.378]]) {
      expect(items.some((e) => e.type === 'circle' && Math.abs(e.center.x - x) < 1e-3 && Math.abs(e.center.y - y) < 1e-3), `(${x},${y})`).toBe(true);
    }
  });

  it('rectangular and path arrays leave nothing selected either', () => {
    const doc = setup();
    const rect = ok(buildArrayCreation(doc, new Set(['A']), { kind: 'rect', rows: 2, cols: 3, rowSp: 50, colSp: 50 }));
    expect(rect.selection.size).toBe(0);
    expect(rect.copies).toBe(5);
    const path = ok(buildArrayCreation(doc, new Set(['B', 'path']), { kind: 'path', pathEntityId: 'path', mode: 'count', value: 4, align: false }));
    expect(path.selection.size).toBe(0);
    expect(path.docPatch(doc).entities.find((e) => e.id === 'path')?.arrayMeta).toBeUndefined();
  });

  it('path array without a source says so', () => {
    const r = buildArrayCreation(setup(), new Set(['path']), { kind: 'path', pathEntityId: 'path', mode: 'count', value: 4, align: false });
    expect('error' in r && r.error).toBe('ARRAYPATH: Select source object(s) and a valid path curve.');
  });
});
