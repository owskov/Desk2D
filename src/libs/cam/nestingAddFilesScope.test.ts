import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type PolylineEntity } from '@core/index';
import { pt } from '@geom/index';
import {
  buildCompositeNestDocument,
  resolveScopeAfterExternalAdd,
  type NestExternalSource,
} from './nestingBatch';

function makeRect(doc: ReturnType<typeof createBlankDocument>, x: number, y: number, w: number, h: number): PolylineEntity {
  return {
    ...makeBaseProps(doc),
    id: createId(),
    type: 'polyline',
    closed: true,
    vertices: [pt(x, y), pt(x + w, y), pt(x + w, y + h), pt(x, y + h)],
  };
}

describe('A.5 · + Add Files keeps both active drawing and added files', () => {
  it('keeps "all" and "selection" when the active drawing has entities', () => {
    expect(resolveScopeAfterExternalAdd('all', 5)).toBe('all');
    expect(resolveScopeAfterExternalAdd('selection', 5)).toBe('selection');
    expect(resolveScopeAfterExternalAdd('files-only', 5)).toBe('files-only');
  });

  it('switches to "files-only" only when the active drawing is empty', () => {
    expect(resolveScopeAfterExternalAdd('all', 0)).toBe('files-only');
    expect(resolveScopeAfterExternalAdd('selection', 0)).toBe('files-only');
    expect(resolveScopeAfterExternalAdd('files-only', 0)).toBe('files-only');
  });

  it('keeps parts from both the active drawing and newly added external files in composite build', () => {
    const baseDoc = createBlankDocument('active.dxf', 'mm');
    const activeRect = makeRect(baseDoc, 0, 0, 200, 100);
    baseDoc.entities.push(activeRect);

    const extDoc = createBlankDocument('extra.dxf', 'mm');
    const extRect = makeRect(extDoc, 0, 0, 120, 80);
    extDoc.entities.push(extRect);

    const extSource: NestExternalSource = {
      sourceId: 'file-1',
      fileName: 'extra.dxf',
      kind: 'file',
      doc: extDoc,
      originalUnits: 'mm',
    };

    const nextScope = resolveScopeAfterExternalAdd('all', baseDoc.entities.length);
    const includeBaseDoc = nextScope !== 'files-only';
    const composite = buildCompositeNestDocument(
      baseDoc,
      baseDoc.entities.map((e) => e.id),
      includeBaseDoc,
      [extSource],
      { groupHoles: true, autoChainOpenContours: true, resolveBlocks: true },
    );

    expect(nextScope).toBe('all');
    expect(composite.parts).toHaveLength(2);
    const kinds = new Set([...composite.partMetaById.values()].map((m) => m.sourceKind));
    expect(kinds).toEqual(new Set(['drawing', 'file']));
  });
});
