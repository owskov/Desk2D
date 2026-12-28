import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type LineEntity } from '@core/index';
import { deserializeProject, serializeProject } from '@export/index';
import { commitIsoLink, previewIsoLink, syncIsoLinks } from './isoLink';
import { isoLinkText } from './isoLinkText';
import { overkillDocument } from './modifyOps';
import { planExportCleanup } from './exportCleanup';
import { diagnoseOpenOutlines, removeNestDuplicates } from '../cam/nestPrep';
import { extractNestableParts } from '../cam/nestingEngine';
import { applyLaserCleanupToDocument, cleanDocumentForLaser, getDefaultLaserProfile } from '../laser/laserCleanup';

function drawing() {
  const part = createBlankDocument('Plate', 'mm');
  const line = (id: string, x: number, y: number, u: number, v: number): LineEntity =>
    ({ ...makeBaseProps(part), id, type: 'line', p1: { x, y }, p2: { x: u, y: v } });
  const edges = [line('B', 0, 0, 100, 0), line('R', 100, 0, 100, 60),
    line('T', 100, 60, 0, 60), line('L', 0, 60, 0, 0)];
  part.entities = edges;
  return { part, line, edges, ids: edges.map(e => e.id) };
}

function view(doc: CadDocument, ids: string[], mode: 'iso-top' | 'cylinder' = 'iso-top') {
  return commitIsoLink(doc, previewIsoLink(doc, ids, mode).link, { x: 250, y: 0 });
}

describe('Linked sources survive cleanup', () => {
  for (const command of ['OVERKILL', 'nest'] as const) {
    it.each(['ABC', 'ACB', 'BAC', 'BCA', 'CAB', 'CBA'])(command + ' keeps the selected length through F2D (%s)', order => {
      const { part, line } = drawing();
      part.entities = [...order].map(id => id === 'C' ? line(id, 50, 0, 150, 0) : line(id, 0, 0, 100, 0));
      const { doc } = view(part, ['B']);
      const before = structuredClone(doc);
      const next = command === 'nest' ? removeNestDuplicates(doc, [...order]).doc : overkillDocument(doc).doc;
      const result = syncIsoLinks(doc, next);
      expect(result.warnings).toEqual([]);
      const back = deserializeProject(serializeProject(result.doc));
      expect(back.entities).toHaveLength(3);
      const [source] = back.isoLinks![0].sourceIds;
      expect(back.isoLinks![0].sourceIds).toHaveLength(1);
      expect(back.entities.find(e => e.id === source)).toMatchObject({ p1: { x: 0 }, p2: { x: 100 } });
      expect(back.entities.find(e => e.id === 'C')).toMatchObject({ p1: { x: 100 }, p2: { x: 150 } });
      const member = back.entities.find(e => e.isoLinkId);
      expect(member?.type).toBe('line');
      if (member?.type === 'line') {
        expect(Math.hypot(member.p2.x - member.p1.x, member.p2.y - member.p1.y)).toBeCloseTo(100);
      }
      expect(doc).toEqual(before);
    });
  }

  for (const mode of ['iso-top', 'cylinder'] as const) {
    it.each([2, 4])('export cleanup joins only fully selected originals in ' + mode + ' (%i)', n => {
      const { part, ids } = drawing();
      const { doc } = view(part, ids.slice(0, n), mode);
      const plan = planExportCleanup(doc, true);
      const out = syncIsoLinks(doc, plan.doc);
      expect(plan.counts.joined).toBe(4);
      expect(plan.doc.entities.filter(e => e.isoLinkId)).toEqual(doc.entities.filter(e => e.isoLinkId));
      if (n === 2) {
        expect(out.doc).toBe(doc);
        expect(out.warnings).toContain(isoLinkText('partialOutline'));
      } else {
        expect(out.warnings).toEqual([]);
        const joined = out.doc.entities.find(e => !e.isoLinkId)!;
        expect(joined.type).toBe('polyline');
        expect(out.doc.isoLinks?.[0]?.sourceIds).toEqual([joined.id]);
        expect(out.doc.entities.some(e => e.isoLinkId)).toBe(true);
      }
    });
  }

  it.each([0, -50])('diagnoses the remaining stretches after trimming an overlap (start %i)', x => {
    const { part, line } = drawing();
    part.entities = [line('B', 0, 0, 100, 0), line('C', x || 50, 0, 150, 0),
      line('R', 150, 0, 150, 60), line('T', 150, 60, x, 60), line('L', x, 60, x, 0)];
    const { doc } = view(part, ['B']);
    const scopeIds = part.entities.map(e => e.id);
    const ex = extractNestableParts(doc);
    // The full-width free line may itself close a part before cleanup.
    // Exercise both returned stretches directly in the open-outline analysis.
    const skipped = x === 0 ? ex.skipped : part.entities.map(e => ({
      entityId: e.id, entityType: e.type, layer: e.layer, reason: 'Open curve (does not form a closed loop)',
    }));
    const report = diagnoseOpenOutlines(doc, skipped, x === 0 ? ex.parts : [], { scopeIds });
    expect(extractNestableParts(removeNestDuplicates(doc, scopeIds).doc).parts).toHaveLength(1);
    expect(report).toHaveLength(1);
    expect(report[0].gap).toBeNull();
    expect(report[0].fix).toBe('remove-duplicates');
  });

  it.each([2, 4])('preserves a dependent view of %i sides through duplicate removal and joining', n => {
    const { part, edges, ids } = drawing();
    part.entities = [...edges.map(e => ({ ...e, id: 'free' + e.id })), ...edges];
    const a = view(part, ids);
    const b = view(a.doc, a.memberIds.slice(0, n));
    const { doc } = b;
    const before = structuredClone(doc);
    const cleanup = structuredClone(cleanDocumentForLaser(doc, getDefaultLaserProfile()));
    const out = syncIsoLinks(doc, applyLaserCleanupToDocument(doc, cleanup));
    expect(doc).toEqual(before);
    if (n === 2) {
      expect(out.blockedLinkId).toBe(b.link!.id);
      expect(out.warnings).toContain(isoLinkText('partialOutline'));
      expect(out.doc).toBe(doc);
    } else {
      expect(out.warnings).toEqual([]);
      expect(out.doc.isoLinks).toHaveLength(2);
      expect(out.doc.entities).toHaveLength(3);
    }
  });
});
