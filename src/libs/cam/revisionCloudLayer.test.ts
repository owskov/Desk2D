/**
 * sammenlign-panel-01: revision clouds saved from DWG Compare live on their own layer REVISION_CLOUDS. They are
 * part of the drawing (DXF, F2D, DWG and the PDF keep them) but never part of a cutting file: 2D Nesting, CNC / CAM
 * (G-code and the cut DXF / SVG), Illustrator → Laser (Laser Studio), Laser Clean and the Pre-Export Check.
 */
import { describe, expect, it } from 'vitest';
import { REVISION_CLOUD_LAYER, addRevisionClouds, createBlankDocument, createId, makeBaseProps, type CadDocument, type PolylineEntity } from '@core/index';
import { generateRevCloudVertices } from '@geom/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { laserFileDocument } from '@dxf/laserFile';
import { exportDocumentToSvg } from '@export/index';
import { buildSheetLocalExportDocument, isNonCuttingLayer, nestParts2D } from './nestingEngine';
import { resolveNestRemnant } from './nestRemnant';
import { exportDocumentToGcode, isCamPartCandidate } from './camOps';
import { classifyLayerAutoRole, getAiLaserPreset, prepareAiForLaser } from '../laser/aiToLaser';
import { cleanDocumentForLaser, getDefaultLaserProfile, writeLaserDxf } from '../laser/laserCleanup';
import { checkCutPaths } from '../laser/cutPathCheck';

function rect(doc: CadDocument, x: number, y: number, w: number, h: number, layer = 'CUT'): PolylineEntity {
  return {
    ...makeBaseProps(doc),
    id: createId(),
    layer,
    type: 'polyline',
    closed: true,
    vertices: [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }],
  };
}

/** Two plates on CUT with a saved revision cloud around each (closed, so it looks like a part to a naive filter). */
function drawingWithClouds(): CadDocument {
  const doc = createBlankDocument('plates', 'mm');
  doc.layers.push({ ...doc.layers[0], name: 'CUT' });
  doc.entities.push(rect(doc, 0, 0, 200, 120), rect(doc, 0, 200, 150, 90));
  const cloud = (x0: number, y0: number, x1: number, y1: number) =>
    generateRevCloudVertices([{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }], 12, true);
  return addRevisionClouds(doc, [cloud(-20, -20, 220, 140), cloud(-20, 180, 170, 310)]).doc;
}
const onClouds = (layer: string) => layer.toUpperCase() === REVISION_CLOUD_LAYER;

describe('REVISION_CLOUDS is never cut (sammenlign-panel-01)', () => {
  it('never nests a cloud on a remnant or exports one in the sheet DXF', () => {
    const doc = drawingWithClouds();
    const sheet = rect(doc, 500, 0, 600, 400);
    const ids = doc.entities.map(e => e.id);
    doc.entities.push(sheet);
    const remnant = resolveNestRemnant(doc, sheet.id);
    if (!remnant.ok) throw new Error(remnant.problem);
    const res = nestParts2D(doc, ids, {
      sheetWidth: 600, sheetHeight: 400, spacing: 5, quality: 'fast', excludeNonCuttingLayers: false, sheetContour: remnant.contour,
    });
    expect(res.placedCount).toBe(2);
    const out = buildSheetLocalExportDocument(doc, res, 0, { includeRemnantOutline: true })!;
    const back = parseDxf(writeDxf(out.exportDoc));
    expect(back.entities.filter(e => onClouds(e.layer))).toHaveLength(0);
    expect(back.entities.filter(e => e.layer === 'CUT')).toHaveLength(2);
  });

  it.each([false, true])('laser DXF omits clouds in model, blocks and paper space (keep extras: %s)', (keepExtras) => {
    const doc = drawingWithClouds();
    const [plate, secondPlate, modelCloud, cloud] = doc.entities;
    doc.entities = [plate, modelCloud];
    doc.blocks.PLATE = { name: 'PLATE', basePoint: { x: 0, y: 0 }, entities: [cloud, secondPlate] };
    doc.entities.push({ ...makeBaseProps(doc), type: 'insert', blockName: 'PLATE', position: { x: 0, y: 0 }, scaleX: 1, scaleY: 1, rotation: 0 });
    doc.layouts[0].paperEntities = [{ ...cloud, id: createId() }];
    doc.currentLayer = REVISION_CLOUD_LAYER;
    const original = structuredClone(doc);
    const dxf = writeDxf(laserFileDocument(doc, keepExtras), { xrefsAsBlocks: true });
    expect(dxf).not.toContain(REVISION_CLOUD_LAYER);
    const back = parseDxf(dxf);
    expect(back.entities.map(e => e.type)).toEqual(['polyline', 'insert']);
    expect(back.blocks.PLATE.entities.map(e => e.layer)).toEqual(['CUT']);
    expect(back.layouts.flatMap(l => l.paperEntities ?? []).some(e => onClouds(e.layer))).toBe(false);
    expect(doc).toEqual(original);
  });

  it.each(['default', 'keep', 'cut', 'engrave'] as const)('Laser Clean writes just the two plates (%s)', (choice) => {
    const keepLayers = choice === 'keep' ? '*' : '';
    const layerChoices = choice === 'cut' || choice === 'engrave' ? new Map([[REVISION_CLOUD_LAYER.toLowerCase(), choice]]) : undefined;
    const profile = { ...getDefaultLaserProfile(), keepLayers };
    const result = cleanDocumentForLaser(drawingWithClouds(), profile, { layerChoices });
    const back = parseDxf(writeLaserDxf(result, profile.output).text);
    expect(back.entities.filter(e => e.type === 'polyline')).toHaveLength(2);
    expect(result.kept.some(e => onClouds(e.layer))).toBe(false);
  });

  it('2D Nesting never nests a cloud, also with "skip non-cutting layers" off', () => {
    expect(isNonCuttingLayer(REVISION_CLOUD_LAYER)).toBe(true);
    for (const exclude of [true, false]) {
      const doc = drawingWithClouds();
      const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
        sheetWidth: 600, sheetHeight: 400, spacing: 5, quality: 'fast', excludeNonCuttingLayers: exclude,
      });
      expect(res.placedCount, `exclude ${exclude}`).toBe(2);
      expect(res.addedEntities.filter((e) => e.nestCopy?.role === 'part' && onClouds(e.layer)), `exclude ${exclude}`).toEqual([]);
    }
  });

  it('CNC / CAM never takes a cloud as a part, and G-code of the whole drawing has no cloud path', () => {
    const doc = drawingWithClouds();
    const candidates = doc.entities.filter((e) => isCamPartCandidate(doc, e));
    expect(candidates.filter((e) => onClouds(e.layer))).toEqual([]);
    expect(candidates).toHaveLength(2);
    const all = exportDocumentToGcode(doc, undefined, { cutDepth: 3, stepDown: 3, holdingTabs: 0, units: 'mm' });
    const plates = exportDocumentToGcode({ ...doc, entities: doc.entities.filter((e) => !onClouds(e.layer)) }, undefined, { cutDepth: 3, stepDown: 3, holdingTabs: 0, units: 'mm' });
    expect(all.error).toBeUndefined();
    expect(all.pathCount).toBe(plates.pathCount);
    expect(all.gcode).not.toMatch(/X-20\.000/);
  });

  it('the cutting-file SVG leaves the clouds out; a plain SVG keeps them', () => {
    const doc = drawingWithClouds();
    expect(exportDocumentToSvg(doc, { theme: 'light', background: false, constructionLines: false })).not.toContain(REVISION_CLOUD_LAYER);
    expect(exportDocumentToSvg(doc, { theme: 'light', background: false })).toContain(REVISION_CLOUD_LAYER);
  });

  it('Laser Studio (Illustrator → Laser) ignores the layer and cuts only the plates', () => {
    expect(classifyLayerAutoRole(REVISION_CLOUD_LAYER, true, undefined, false, {})).toBe('ignore');
    const res = prepareAiForLaser(drawingWithClouds(), getAiLaserPreset('auto'));
    expect(res.cutEntities.filter((e) => onClouds(e.layer))).toEqual([]);
    expect(res.cutEntities.length).toBeGreaterThan(0);
  });

  it('Laser Clean removes the clouds and keeps the two plates', () => {
    const res = cleanDocumentForLaser(drawingWithClouds(), getDefaultLaserProfile());
    expect(res.kept.filter((e) => onClouds(e.layer))).toEqual([]);
    expect(res.kept.filter((e) => e.layer === 'CUT')).toHaveLength(2);
  });

  it('the Pre-Export Check counts no cloud as a cut', () => {
    const doc = drawingWithClouds();
    expect(checkCutPaths({ ...doc, entities: doc.entities.filter((e) => onClouds(e.layer)) }).paths).toBe(0);
  });

  it('a plain DXF save keeps the clouds, printable, so the drawing and its PDF still show them', () => {
    const back = parseDxf(writeDxf(drawingWithClouds()), 'plates.dxf');
    expect(back.entities.filter((e) => onClouds(e.layer))).toHaveLength(2);
    expect(back.layers.find((l) => l.name === REVISION_CLOUD_LAYER)?.printable).toBe(true);
  });
});
