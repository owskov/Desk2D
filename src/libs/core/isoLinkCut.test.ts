import { describe, expect, it } from 'vitest';
import { peditAdvanced } from './v4ModifyOps';
import { pasteCopiedLinks } from '../../engine/copySelection';
import { startCommand } from '../../engine/commandRunner';
import { tryStartCamCommand } from '../../engine/camCommands';
import { enterBlockEditorSession, saveBlockEditorSession, routeAndProtectActiveTrace, isoLinkText, cloneEntity, cloneEntitySetWithRemap, overkillDocument, runGeometryDoctor, syncIsoLinks, commitIsoLink, createBlankDocument, makeBaseProps, previewIsoLink } from '@core/index';
import { laserFileDocument, withoutLaserFileExtras } from '@dxf/laserFile';
import { writeDxf } from '@dxf/index';
import { exportDocumentToSvg } from '@export/svgExporter';
import { applyLaserCleanupToDocument, cleanDocumentForLaser, getDefaultLaserProfile } from '../laser/laserCleanup';
import { removeNestDuplicates } from '../cam/nestPrep';
import { extractNestableParts } from '../cam/nestingEngine';
import { prepareAiForLaser } from '../laser/aiToLaser';
import { densifyCurvesForCutFile, exportDocumentToGcode, planKerfToolpaths } from '../cam/camOps';
import { analyzeSplitParts, buildSplitPartDocument, createDefaultSplitProfile, resolveSplitPartsForExport } from '../export/partSplitter';
import { generateWoodworkingCutList } from '../niche/nicheOps';

function bracket() {
  const part = createBlankDocument('Bracket', 'mm');
  part.entities.push({
    ...makeBaseProps(part), id: 'plate', type: 'polyline', closed: true,
    vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }],
  });
  const prep = previewIsoLink(part, ['plate'], 'iso-top');
  const { doc, memberIds } = commitIsoLink(part, prep.link, { x: 250, y: 0 });
  expect(memberIds.length).toBeGreaterThan(0);
  return { part, doc, memberIds };
}

describe('Linked iso illustrations are not parts', () => {
  it('keeps the drawing DXF complete but cuts only the plate in the laser DXF', () => {
    const { part, doc } = bracket();
    const geometry = (text: string) => text.split('ENTITIES').pop()!.split('ENDSEC')[0];
    expect(laserFileDocument(doc, true).entities).toEqual(part.entities);
    expect(laserFileDocument(doc, true).layouts).toEqual(part.layouts);
    expect(geometry(writeDxf(doc))).not.toEqual(geometry(writeDxf(part)));
    expect(geometry(writeDxf(withoutLaserFileExtras(doc)))).toEqual(geometry(writeDxf(withoutLaserFileExtras(part))));
  });

  it('keeps the illustration out of cut SVG bounds and paths', () => {
    const { part, doc } = bracket();
    expect(exportDocumentToSvg(doc, { cutFile: true })).toEqual(exportDocumentToSvg(part, { cutFile: true }));
  });

  it('leaves the view out of laser cleanup', () => {
    const { doc, memberIds } = bracket();
    expect(cleanDocumentForLaser(doc, getDefaultLaserProfile()).kept.map(e => e.id)).toEqual(['plate']);
    expect(cleanDocumentForLaser(doc, getDefaultLaserProfile(), { scopeIds: new Set(memberIds) }).kept).toHaveLength(0);
  });

  it('splits a plate with two holes into one full-sized DXF, even with its illustration nearby', () => {
    const { part } = bracket();
    for (const x of [20, 80]) {
      part.entities.push({ ...makeBaseProps(part), id: 'hole' + x, type: 'circle', center: { x, y: 25 }, radius: 5 });
    }
    const ids = part.entities.map(e => e.id);
    const prep = previewIsoLink(part, ids, 'iso-top');
    const { doc, memberIds } = commitIsoLink(part, prep.link, { x: 115, y: 0 });
    const profile = createDefaultSplitProfile();
    const reference = analyzeSplitParts(part, profile).parts[0];
    for (const entityIds of [undefined, [...ids, ...memberIds]]) {
      const analysis = analyzeSplitParts(doc, profile, { entityIds });
      expect(analysis.parts).toHaveLength(1);
      expect(analysis.parts[0].bbox).toEqual(reference.bbox);
      const [resolved] = resolveSplitPartsForExport(doc, analysis, profile);
      const split = buildSplitPartDocument(doc, resolved, profile);
      expect(split.entities.map(e => e.type).sort()).toEqual(['circle', 'circle', 'polyline']);
      expect(writeDxf(split)).not.toContain('ELLIPSE');
    }
    expect(analyzeSplitParts(doc, profile, { entityIds: memberIds }).parts).toHaveLength(0);
  });

  it('blocks a view created in a block editor before its members can become orphaned', () => {
    const { part } = bracket();
    part.blocks.B1 = { name: 'B1', description: '', basePoint: { x: 0, y: 0 }, entities: part.entities };
    part.entities = [];
    const session = enterBlockEditorSession(part, 'B1')!;
    const editor = { ...part, entities: session.editingEntities };
    const prep = previewIsoLink(editor, [editor.entities[0].id], 'iso-top');
    const edited = commitIsoLink(editor, prep.link, { x: 250, y: 0 });
    expect(edited.memberIds).toHaveLength(1);
    expect(saveBlockEditorSession(part, 'B1', edited.doc.entities, session.basePoint)).toBe(part);
    expect(part.blocks.B1.entities.some(e => e.isoLinkId)).toBe(false);
  });

  it('keeps link data and view geometry out of a read-only trace, but accepts normal markup', () => {
    const { part } = bracket();
    part.activeTraceId = 'review';
    part.traces = [{ id: 'review', name: 'Notes', createdAt: '', author: '', visible: true, entities: [] }];
    const prep = previewIsoLink(part, ['plate'], 'iso-top');
    const edited = commitIsoLink(part, prep.link, { x: 250, y: 0 });
    const traced = routeAndProtectActiveTrace(part, edited.doc);
    expect(traced.blockedBaseEdit).toBe(true);
    expect(traced.doc).toBe(part);
    const markup = { ...part, entities: [...part.entities, cloneEntity(part.entities[0], true)] };
    expect(routeAndProtectActiveTrace(part, markup).doc.traces![0].entities).toHaveLength(1);
  });

  it('pastes ordinary objects into another drawing, without orphan member tags', () => {
    const { doc } = bracket();
    const target = createBlankDocument('Copy', 'mm');
    const view = doc.entities.filter(e => e.isoLinkId);
    const paste = pasteCopiedLinks(doc, target, view, {}, 1, 25, 0);
    const after = syncIsoLinks(target, { ...target, entities: paste.entities }).doc;
    expect(after.entities[0].isoLinkId).toBeUndefined();
    expect(laserFileDocument(after, true).entities).toHaveLength(1);
    expect(extractNestableParts(after).parts).toHaveLength(1);
    expect(view[0].isoLinkId).toBeDefined();
  });

  it.each([true, false])('requires Break link before putting a view into a block (convert=%s)', convert => {
    const { doc } = bracket();
    const children = cloneEntitySetWithRemap(doc.entities.filter(e => e.isoLinkId), e => cloneEntity(e));
    const def = { name: 'VIEW', description: '', basePoint: { x: 0, y: 0 }, entities: children };
    const next = syncIsoLinks(doc, {
      ...doc, blocks: { ...doc.blocks, VIEW: def },
      entities: convert ? doc.entities.filter(e => !e.isoLinkId) : doc.entities,
    });
    expect(next.blockedLinkId).toBe(doc.isoLinks![0].id);
    expect(next.doc).toBe(doc);
    expect(extractNestableParts(next.doc).parts).toHaveLength(1);
  });

  it('keeps the surviving plate linked when the second identical outline was the original', () => {
    const { doc } = bracket();
    const copy = cloneEntity(doc.entities[0], true);
    doc.entities.unshift(copy);
    const report = runGeometryDoctor(doc);
    expect(report.duplicatesRemoved).toBe(1);
    const after = syncIsoLinks(doc, report.doc);
    expect(after.doc.isoLinks?.[0]?.sourceIds).toEqual([copy.id]);
    expect(after.warnings).toEqual([]);
  });

  it.each([[true, true], [true, false], [false, true], [false, false]])(
    'cleans a repeated cut without losing the source (duplicate first=%s, partial=%s)', (first, partial) => {
      const part = createBlankDocument('Plate', 'mm');
      const corners = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }];
      corners.forEach((p1, i) => part.entities.push({ ...makeBaseProps(part), type: 'line', p1, p2: corners[(i+1)%4] }));
      const prep = previewIsoLink(part, part.entities.map(e => e.id), 'iso-top');
      const { doc } = commitIsoLink(part, prep.link, { x: 250, y: 0 });
      const copy = cloneEntity(part.entities[0], true);
      if (partial && copy.type === 'line') copy.p2 = { x: 75, y: 0 };
      if (first) doc.entities.unshift(copy);
      else doc.entities.push(copy);
      const before = structuredClone(doc);
      const clean = overkillDocument(doc);
      expect(clean.removedCount + clean.mergedCount).toBe(1);
      const nest = removeNestDuplicates(doc, doc.entities.map(e => e.id));
      expect(nest.count.total).toBe(1);
      for (const patch of [clean.doc, nest.doc]) {
        const after = syncIsoLinks(doc, patch);
        const plate = laserFileDocument(after.doc, true);
        expect(plate.entities).toHaveLength(4);
        expect(new Set(after.doc.isoLinks![0].sourceIds)).toEqual(new Set(plate.entities.map(e => e.id)));
        expect(after.doc.entities.filter(e => e.isoLinkId)).toHaveLength(4);
        expect(after.warnings).toEqual([]);
      }
      expect(doc).toEqual(before);
    },
  );

  it.each([true, false])('does not extend a linked edge during partial overlap cleanup (free first=%s)', first => {
    const { doc } = loosePlate(1);
    const loose = { ...makeBaseProps(doc), type: 'line' as const, id: 'free', p1: { x: 50, y: 0 }, p2: { x: 150, y: 0 } };
    if (first) doc.entities.unshift(loose);
    else doc.entities.push(loose);
    const nest = removeNestDuplicates(doc, ['free', 'L0']);
    for (const patch of [overkillDocument(doc).doc, nest.doc]) {
      const after = syncIsoLinks(doc, patch).doc;
      expect(after.entities.find(e => e.id === 'L0')).toEqual(doc.entities.find(e => e.id === 'L0'));
      expect(after.entities.find(e => e.id === 'free')).toMatchObject({ p1: { x: 100, y: 0 }, p2: { x: 150, y: 0 } });
      expect(after.entities.filter(e => e.isoLinkId)).toEqual(doc.entities.filter(e => e.isoLinkId));
    }
  });

  it('retains both ends of a free line covering an original in reverse', () => {
    const { doc } = loosePlate(1);
    doc.entities.unshift({ ...makeBaseProps(doc), type: 'line', id: 'free', p1: { x: 150, y: 0 }, p2: { x: -25, y: 0 } });
    const after = syncIsoLinks(doc, overkillDocument(doc).doc);
    const lines = after.doc.entities.filter(e => !e.isoLinkId && e.type === 'line' && e.p1.y === 0 && e.p2.y === 0);
    expect(lines).toHaveLength(3);
    expect(lines).toMatchObject([
      { id: 'L0', p1: { x: 0 }, p2: { x: 100 } },
      { id: 'free', p1: { x: 150 }, p2: { x: 100 } },
      { p1: { x: 0 }, p2: { x: -25 } },
    ]);
    expect(after.doc.isoLinks![0].sourceIds).toEqual(['L0']);
    expect(after.warnings).toEqual([]);
  });

  it.each(['plate', 'edge', 'joined'])('keeps linked %s after laser cleanup removes a duplicate', kind => {
    const { doc } = kind === 'plate' ? bracket() : loosePlate(kind === 'edge' ? 1 : 4);
    if (kind === 'edge') doc.entities = doc.entities.filter(e => e.isoLinkId || e.id === 'L0');
    doc.entities.unshift(cloneEntity(doc.entities[0], true));
    const before = structuredClone(doc);
    const result = structuredClone(cleanDocumentForLaser(doc, getDefaultLaserProfile()));
    const next = applyLaserCleanupToDocument(doc, result);
    const after = syncIsoLinks(doc, next);
    const kept = after.doc.entities.filter(e => !e.isoLinkId);
    expect(kept).toHaveLength(1);
    expect(after.doc.isoLinks?.[0]?.sourceIds).toEqual([kept[0].id]);
    expect(after.doc.entities.filter(e => e.isoLinkId)).toHaveLength(1);
    expect(after.warnings).toEqual([]);
    expect(doc).toEqual(before);
  });

  it('protects an original covered by a polyline during nest cleanup', () => {
    const { part } = bracket();
    part.entities.push({ ...makeBaseProps(part), id: 'edge', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } });
    const prep = previewIsoLink(part, ['edge'], 'iso-top');
    const { doc } = commitIsoLink(part, prep.link, { x: 250, y: 0 });
    const result = removeNestDuplicates(doc, ['plate', 'edge']);
    expect(result.count.total).toBe(0);
    expect(result.count.linked).toBe(1);
    expect(syncIsoLinks(doc, result.doc).doc.isoLinks![0].sourceIds).toEqual(['edge']);
  });

  function loosePlate(n = 4) {
    const part = createBlankDocument('Plate', 'mm');
    const corners = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }];
    corners.forEach((p1, i) => part.entities.push({ ...makeBaseProps(part), id: 'L' + i, type: 'line', p1, p2: corners[(i+1)%4] }));
    const prep = previewIsoLink(part, part.entities.slice(0, n).map(e => e.id), 'iso-top');
    return commitIsoLink(part, prep.link, { x: 250, y: 0 });
  }

  it.each([true, false])('tracks exactly the edges joined by PEDIT (whole=%s)', whole => {
    const part = createBlankDocument('Plate', 'mm');
    const pl = { ...makeBaseProps(part), id: 'P', type: 'polyline' as const, closed: false,
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }] };
    part.entities.push(pl, { ...makeBaseProps(part), id: 'E', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 50 } });
    const prep = previewIsoLink(part, whole ? ['P', 'E'] : ['P'], 'iso-top');
    const { doc } = commitIsoLink(part, prep.link, { x: 250, y: 0 });
    const next = peditAdvanced(doc, pl, { kind: 'join', candidateIds: ['E'] });
    expect(next.entity!.id).not.toBe(pl.id);
    const after = syncIsoLinks(doc, next.doc);
    if (whole) {
      expect(after.doc.isoLinks?.[0]?.sourceIds).toEqual([next.entity!.id]);
      expect(after.warnings).toEqual([]);
    } else {
      expect(after.doc).toBe(doc);
      expect(after.warnings).toContain(isoLinkText('partialOutline'));
    }
  });

  it.each(['EXPLODE', 'JOIN', 'OVERKILL'] as const)('propagates %s to a dependent projection', cmd => {
    const { doc, memberIds } = cmd === 'JOIN' ? loosePlate() : bracket();
    if (cmd === 'OVERKILL') doc.entities.unshift(cloneEntity(doc.entities[0], true));
    const prep = previewIsoLink(doc, memberIds, 'iso-left');
    const { doc: input } = commitIsoLink(doc, prep.link, { x: 0, y: 200 });
    const patch = cmd === 'OVERKILL' ? overkillDocument(input).doc :
      startCommand(cmd, input, new Set(doc.entities.filter(e => !e.isoLinkId).map(e => e.id))).docPatch!(input);
    const after = syncIsoLinks(input, patch);
    expect(after.doc.isoLinks).toHaveLength(2);
    const ids = after.doc.entities.filter(e => e.isoLinkId === doc.isoLinks![0].id).map(e => e.id);
    expect(ids).toHaveLength(cmd === 'EXPLODE' ? 4 : 1);
    expect(after.doc.isoLinks![1].sourceIds).toEqual(ids);
    expect(after.warnings).toEqual([]);
  });

  it.each([1, 2])('checks membership of a joined subset in a downstream projection (%s edges)', count => {
    const { doc, memberIds } = loosePlate();
    const prep = previewIsoLink(doc, memberIds.slice(0, count), 'iso-left');
    const { doc: input } = commitIsoLink(doc, prep.link, { x: 0, y: 200 });
    const patch = startCommand('JOIN', input, new Set(['L0', 'L1'])).docPatch!(input);
    const after = syncIsoLinks(input, patch);
    if (count === 1) {
      expect(after.blockedLinkId).toBe(input.isoLinks![1].id);
      expect(after.doc).toBe(input);
    } else {
      expect(after.warnings).toEqual([]);
      expect(after.doc.isoLinks?.[1]?.sourceIds).toHaveLength(1);
    }
  });

  it('only projects the four pieces of the linked outline when exploding coincident plates', () => {
    const { doc } = bracket();
    const copy = cloneEntity(doc.entities[0], true);
    doc.entities.push(copy);
    const patch = startCommand('EXPLODE', doc, new Set(['plate', copy.id])).docPatch!(doc);
    const after = syncIsoLinks(doc, patch);
    expect(after.doc.entities.filter(e => !e.isoLinkId)).toHaveLength(8);
    expect(after.doc.isoLinks?.[0]?.sourceIds).toHaveLength(4);
    expect(after.doc.entities.filter(e => e.isoLinkId)).toHaveLength(4);
  });

  it.each(['EXPLODE', 'JOIN'] as const)('rejects %s replacing ALL members instead of creating cut geometry', cmd => {
    const { doc, memberIds } = cmd === 'EXPLODE' ? bracket() : loosePlate();
    const patch = startCommand(cmd, doc, new Set(memberIds)).docPatch!;
    const after = syncIsoLinks(doc, patch(doc));
    expect(after.blockedLinkId).toBe(doc.isoLinks![0].id);
    expect(after.doc).toBe(doc);
    expect(extractNestableParts(after.doc).parts).toHaveLength(1);
  });

  it.each(['JOIN', 'LASERCLEAN'] as const)('%s follows whole outlines and refuses to swallow partly linked ones', cmd => {
    for (const n of [4, 2]) {
      const { doc } = loosePlate(n);
      const next = cmd === 'JOIN'
        ? startCommand(cmd, doc, new Set(['L0', 'L1', 'L2', 'L3'])).docPatch!(doc)
        : applyLaserCleanupToDocument(doc, structuredClone(cleanDocumentForLaser(doc, getDefaultLaserProfile())));
      const after = syncIsoLinks(doc, next);
      if (n === 2) {
        expect(after.blockedLinkId).toBe(doc.isoLinks![0].id);
        expect(after.doc).toBe(doc);
      } else {
        expect(after.doc.isoLinks).toHaveLength(1);
        const outline = next.entities.find(e => !e.isoLinkId && e.type === 'polyline')!;
        expect(after.doc.isoLinks![0].sourceIds).toEqual([outline.id]);
        expect(after.doc.entities.filter(e => e.isoLinkId)).toHaveLength(1);
        expect(after.warnings).toEqual([]);
      }
    }
  });

  it('joining only two originals retains both remaining sides', () => {
    const { doc } = loosePlate();
    const next = startCommand('JOIN', doc, new Set(['L0', 'L1'])).docPatch!(doc);
    const after = syncIsoLinks(doc, next);
    expect(after.doc.isoLinks![0].sourceIds).toHaveLength(3);
    expect(after.doc.entities.filter(e => e.isoLinkId)).toHaveLength(3);
    expect(after.warnings).toEqual([]);
  });

  it('does not merge a linked edge into an adjacent unlinked line before checking the outline', () => {
    const part = createBlankDocument('Plate', 'mm');
    const corners = [{ x: 0, y: 0 }, { x: 40, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }];
    corners.forEach((p1, i) => part.entities.push({ ...makeBaseProps(part), type: 'line', p1, p2: corners[(i+1)%5] }));
    const ids = [part.entities[1].id];
    const prep = previewIsoLink(part, ids, 'iso-top');
    const { doc } = commitIsoLink(part, prep.link, { x: 250, y: 0 });
    for (const patch of [runGeometryDoctor(doc).doc, overkillDocument(doc).doc]) {
      const after = syncIsoLinks(doc, patch);
      expect(after.doc.isoLinks?.[0]?.sourceIds).toEqual(ids);
      expect(after.doc.entities.find(e => e.id === ids[0])).toEqual(part.entities[1]);
    }
  });

  it.each([false, true])('leaves a partly linked outline intact and joins an independent one (shared=%s)', shared => {
    const part = createBlankDocument('Plates', 'mm');
    for (const x of [0, 130]) {
      const corners = [{ x, y: 0 }, { x: x + 100, y: 0 }, { x: x + 100, y: 50 }, { x, y: 50 }];
      corners.forEach((p1, i) => part.entities.push({ ...makeBaseProps(part), type: 'line', p1, p2: corners[(i+1)%4] }));
    }
    const ids = part.entities.map(e => e.id);
    const prep = previewIsoLink(part, ids.slice(0, 2), 'iso-top');
    let { doc } = commitIsoLink(part, prep.link, { x: 350, y: 0 });
    if (shared) {
      const other = previewIsoLink(doc, ids, 'iso-left');
      doc = commitIsoLink(doc, other.link, { x: 550, y: 0 }).doc;
    }
    const report = runGeometryDoctor(doc);
    const after = syncIsoLinks(doc, report.doc);
    expect(after.doc.isoLinks?.[0]?.sourceIds).toEqual(ids.slice(0, 2));
    expect(report.outlinesJoined).toBe(1);
    expect(report.outlinesPartlyLinked).toBe(1);
    const partialOnly = tryStartCamCommand('GEOMDOCTOR', doc, new Set(ids.slice(0, 4)))!;
    expect(partialOnly.nextState).toBeNull();
    expect(partialOnly.logs).toContain(isoLinkText('partialOutline'));
    const originals = after.doc.entities.filter(e => !e.isoLinkId);
    expect(originals.filter(e => e.type === 'line').map(e => e.id)).toEqual(ids.slice(0, 4));
    const joined = originals.find(e => e.type === 'polyline')!;
    expect(joined).toBeDefined();
    if (shared) expect(after.doc.isoLinks![1].sourceIds).toEqual([...ids.slice(0, 4), joined.id]);
    expect(after.warnings).toEqual([]);
  });

  it.each([false, true])('repairs original lines without converting a view to a cut path (hole=%s)', hole => {
    const part = createBlankDocument('Plate', 'mm');
    const corners = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }];
    corners.forEach((p1, i) => part.entities.push({ ...makeBaseProps(part), type: 'line', p1, p2: corners[(i+1)%4] }));
    if (hole) part.entities.push({ ...makeBaseProps(part), type: 'circle', center: { x: 20, y: 25 }, radius: 5 });
    const prep = previewIsoLink(part, part.entities.map(e => e.id), 'iso-top');
    const { doc } = commitIsoLink(part, prep.link, { x: 250, y: 0 });
    const after = syncIsoLinks(doc, runGeometryDoctor(doc).doc);
    expect(after.blockedLinkId).toBeUndefined();
    expect(after.doc.isoLinks).toHaveLength(1);
    expect(after.warnings).not.toContain(isoLinkText('notInView'));
    const outline = after.doc.entities.find(e => e.type === 'polyline' && e.closed && !e.isoLinkId)!;
    expect(after.doc.isoLinks![0].sourceIds).toContain(outline.id);
    expect(after.doc.entities.filter(e => e.type === 'polyline' && e.closed && !e.isoLinkId)).toHaveLength(1);
    expect(extractNestableParts(after.doc).parts).toHaveLength(1);
    expect(laserFileDocument(after.doc, true).entities).toHaveLength(hole ? 2 : 1);
  });

  it('does not deduplicate a view member against an ordinary object', () => {
    const { doc } = bracket();
    const member = doc.entities.find(e => e.isoLinkId)!;
    const plain = cloneEntity(member, true);
    delete plain.isoLinkId;
    const result = overkillDocument({ ...doc, entities: [plain, ...doc.entities] });
    expect(result.doc.entities.map(e => e.id)).toContain(member.id);
    expect(result.doc.entities.map(e => e.id)).toContain(plain.id);
  });

  it('nests only the real part', () => {
    const { doc, memberIds } = bracket();
    expect(extractNestableParts(doc).parts).toHaveLength(1);
    expect(extractNestableParts(doc, memberIds).parts).toHaveLength(0);
  });

  it('does not turn a projected curve into an untagged SVG cut path', () => {
    const { doc } = bracket();
    expect(densifyCurvesForCutFile(doc, doc.entities).map(e => e.id)).toEqual(['plate']);
  });

  it('keeps the extent of the laser studio job unchanged', () => {
    const { doc, part } = bracket();
    const box = prepareAiForLaser(part).preview.cutBBox;
    expect(box).toBeTruthy();
    expect(prepareAiForLaser(doc).preview.cutBBox).toEqual(box);
  });

  it('plans only one cutter path', () => {
    const { doc } = bracket();
    expect(planKerfToolpaths(doc, undefined, 0.2).result.createdEntities).toHaveLength(1);
  });

  it('emits G-code only for the plate', () => {
    const { doc, memberIds } = bracket();
    expect(exportDocumentToGcode(doc).pathCount).toBe(1);
    expect(exportDocumentToGcode(doc, memberIds).pathCount).toBe(0);
  });

  it('counts only the plate on the cut list', () => {
    const { doc, memberIds } = bracket();
    expect(generateWoodworkingCutList(doc).rows).toHaveLength(1);
    expect(generateWoodworkingCutList(doc, memberIds).rows).toHaveLength(0);
  });
});
