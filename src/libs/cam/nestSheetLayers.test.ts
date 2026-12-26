/**
 * The sheet edge (NEST_SHEET) and the labels (NEST_LABELS) of a 2D Nesting sheet DXF are reference only. When that
 * file is opened again in Desk2D, no tool may cut them: 2D Nesting, CNC / CAM, Illustrator → Laser (Laser Studio),
 * Laser Clean, the Pre-Export Check and the PDF. Only the parts are cut.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type PolylineEntity } from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { buildSheetLocalExportDocument, isNonCuttingLayer, nestParts2D } from './nestingEngine';
import { isCamPartCandidate } from './camOps';
import { classifyLayerAutoRole, getAiLaserPreset, prepareAiForLaser } from '../laser/aiToLaser';
import { cleanDocumentForLaser, getDefaultLaserProfile } from '../laser/laserCleanup';
import { checkCutPaths } from '../laser/cutPathCheck';

function rect(doc: CadDocument, x: number, y: number, w: number, h: number, layer = 'CUT'): PolylineEntity {
  return {
    ...makeBaseProps(doc),
    id: createId(),
    layer,
    type: 'polyline',
    closed: true,
    vertices: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
  };
}

/** A sheet DXF as the Nesting Studio writes it with both "Sheet frame in DXF" and "Labels in DXF" ticked, opened again. */
function reopenedSheetFile(): CadDocument {
  const doc = createBlankDocument('plates', 'mm');
  doc.layers.push({ ...doc.layers[0], name: 'CUT' });
  doc.entities.push(rect(doc, 0, 0, 200, 120), rect(doc, 0, 200, 150, 90));
  const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
    sheetWidth: 600,
    sheetHeight: 400,
    spacing: 5,
    sheetMargin: 5,
    drawSheetFrames: true,
    drawSheetLabels: true,
    quality: 'fast',
  });
  expect(res.placedCount).toBe(2);
  const built = buildSheetLocalExportDocument(doc, res, 0, { includeFrames: true, includeLabels: true })!;
  const reopened = parseDxf(writeDxf(built.exportDoc), 'plates_nested_sheet_1.dxf');
  expect(reopened.entities.filter((e) => e.layer === 'NEST_SHEET')).toHaveLength(1);
  expect(reopened.entities.some((e) => e.layer === 'NEST_LABELS')).toBe(true);
  return reopened;
}

const REFERENCE_LAYERS = ['NEST_SHEET', 'NEST_LABELS'];
const onReference = (layer: string) => REFERENCE_LAYERS.includes(layer.toUpperCase());

describe('NEST_SHEET and NEST_LABELS are never cut', () => {
  it('2D Nesting reads them as non-cutting layers and nests only the two parts of a reopened sheet file', () => {
    for (const name of REFERENCE_LAYERS) expect(isNonCuttingLayer(name), name).toBe(true);
    const doc = reopenedSheetFile();
    const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
      sheetWidth: 600,
      sheetHeight: 400,
      spacing: 5,
      quality: 'fast',
      excludeNonCuttingLayers: true,
    });
    expect(res.placedCount).toBe(2);
    expect(res.addedEntities.filter((e) => e.nestCopy?.role === 'part' && onReference(e.layer))).toEqual([]);
  });

  it('CNC / CAM never takes the sheet edge or a label as a part', () => {
    const doc = reopenedSheetFile();
    const candidates = doc.entities.filter((e) => isCamPartCandidate(doc, e));
    expect(candidates.filter((e) => onReference(e.layer))).toEqual([]);
    expect(candidates.filter((e) => e.layer === 'CUT')).toHaveLength(2);
  });

  it('Laser Studio (Illustrator → Laser) ignores both layers and cuts only the parts', () => {
    for (const name of REFERENCE_LAYERS) expect(classifyLayerAutoRole(name, true, undefined, false, {}), name).toBe('ignore');
    const res = prepareAiForLaser(reopenedSheetFile(), getAiLaserPreset('auto'));
    expect(res.cutEntities.filter((e) => onReference(e.layer))).toEqual([]);
    expect(res.cutEntities.length).toBeGreaterThan(0);
  });

  it('Laser Clean removes the sheet edge and the labels and keeps the two parts', () => {
    const res = cleanDocumentForLaser(reopenedSheetFile(), getDefaultLaserProfile());
    expect(res.kept.filter((e) => onReference(e.layer))).toEqual([]);
    expect(res.kept.filter((e) => e.layer === 'CUT')).toHaveLength(2);
  });

  it('the Pre-Export Check counts only the parts as cuts', () => {
    const doc = reopenedSheetFile();
    const onlyRef = { ...doc, entities: doc.entities.filter((e) => onReference(e.layer)) };
    expect(onlyRef.entities.length).toBeGreaterThan(0);
    expect(checkCutPaths(onlyRef).paths).toBe(0);
  });

  it('the PDF does not print them: both layers are written and read back as not printable', () => {
    const doc = reopenedSheetFile();
    for (const name of REFERENCE_LAYERS) {
      expect(doc.layers.find((l) => l.name === name)?.printable, name).toBe(false);
    }
  });
});
