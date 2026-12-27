import { describe, expect, it } from 'vitest';
import { countRecordReads } from '../../test-support/workCount';
import { syncAssociativeDimensions } from '@parametric/index';
import { makeBaseProps } from './entityOps';
import { selectionUnitKey, syncIsoLinks } from './isoLink';
import { createBlankDocument, type CadDocument, type CadEntity } from './types';

// A drawing without linked iso views must not get slower because ISOLINK exists.
// Work is counted, not timed, so a busy PC cannot change the result.

function bigDrawing(n: number): CadDocument {
  const doc = createBlankDocument('NoLinks', 'mm');
  const base = makeBaseProps(doc);
  const entities: CadEntity[] = [];
  for (let i = 0; i < n; i++) {
    const x = (i % 200) * 10;
    const y = Math.floor(i / 200) * 10;
    entities.push(i % 3 === 0
      ? { ...base, id: `c${i}`, type: 'circle', center: { x, y }, radius: 2 } as CadEntity
      : { ...base, id: `l${i}`, type: 'line', p1: { x, y }, p2: { x: x + 8, y }, ...(i % 50 === 1 ? { groupId: `g${i % 7}` } : {}) } as CadEntity);
  }
  return { ...doc, entities };
}

function moved(doc: CadDocument): CadDocument {
  const entities = doc.entities.slice();
  const e = entities[1] as Extract<CadEntity, { type: 'line' }>;
  entities[1] = { ...e, p1: { x: e.p1.x + 1, y: e.p1.y } } as CadEntity;
  return { ...doc, entities };
}

describe('ISOLINK costs nothing in drawings without linked views', () => {
  it('the commit sync reads no object of a 20 000-object drawing and returns the same document', () => {
    const prev = bigDrawing(20_000);
    const next = moved(prev);
    const tally = { reads: 0 };
    const watched = { ...next, entities: countRecordReads(next.entities, tally) };
    const res = syncIsoLinks(prev, watched);
    expect(res.doc).toBe(watched);
    expect(res.warnings).toEqual([]);
    expect(tally.reads).toBe(0);
  });

  it('the commit pipeline does the same work with and without the ISOLINK step (relative, same run)', () => {
    const prev = bigDrawing(20_000);
    const next = moved(prev);
    const run = (withIso: boolean) => {
      const tally = { reads: 0 };
      const watched = { ...next, entities: countRecordReads(next.entities, tally) };
      const synced = withIso ? syncIsoLinks(prev, watched).doc : watched;
      syncAssociativeDimensions(synced);
      return tally.reads;
    };
    const without = run(false);
    const withIso = run(true);
    expect(withIso).toBe(without);
  });

  it('picking by selection unit reads at most one more field per object than picking by group', () => {
    const doc = bigDrawing(20_000);
    const count = (key: (e: CadEntity) => string | undefined) => {
      const tally = { reads: 0 };
      const units = new Set<string>();
      for (const e of countRecordReads(doc.entities, tally)) {
        const u = key(e);
        if (u) units.add(u);
      }
      return { reads: tally.reads, units: units.size };
    };
    const byGroup = count((e) => e.groupId);
    const byUnit = count(selectionUnitKey);
    expect(byUnit.units).toBe(byGroup.units);
    // Constant per object (groupId, then isoLinkId when there is no group): no growth with the drawing size.
    expect(byUnit.reads).toBeLessThanOrEqual(2 * byGroup.reads);
  });
});
