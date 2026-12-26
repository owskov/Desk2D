import { describe, expect, it } from 'vitest';
import { pasteCopiedLinks } from '../../engine/copySelection';
import { cloneEntity, cloneEntitySetWithRemap, overkillDocument, runGeometryDoctor, syncIsoLinks, commitIsoLink, createBlankDocument, makeBaseProps, previewIsoLink } from '@core/index';
import { laserFileDocument, withoutLaserFileExtras } from '@dxf/laserFile';
import { writeDxf } from '@dxf/index';
import { exportDocumentToSvg } from '@export/svgExporter';
import { cleanDocumentForLaser, getDefaultLaserProfile } from '../laser/laserCleanup';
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
