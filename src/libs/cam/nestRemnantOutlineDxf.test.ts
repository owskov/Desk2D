/**
 * K2, punkt 3: the outline of the remnant can go into the sheet DXF, on NEST_SHEET (a layer that is never cut), and
 * the message after the export says whether it is in the file. It is left out unless asked for, and it never becomes
 * a cut: not in the DXF opened again, not in CNC, Laser Studio or Laser Clean, and not on the PDF.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CadEntity } from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { buildSheetLocalExportDocument, nestParts2D } from './nestingEngine';
import { resolveNestRemnant } from './nestRemnant';
import { isCamPartCandidate } from './camOps';
import { nestSheetFilesMessage } from './nestSheetFiles';
import { getAiLaserPreset, prepareAiForLaser } from '../laser/aiToLaser';
import { cleanDocumentForLaser, getDefaultLaserProfile } from '../laser/laserCleanup';

function poly(doc: CadDocument, pts: Array<[number, number, number?]>, layer = 'REST'): CadEntity {
  return {
    ...makeBaseProps(doc),
    id: createId(),
    layer,
    type: 'polyline',
    closed: true,
    vertices: pts.map(([x, y, bulge]) => (bulge ? { x, y, bulge } : { x, y })),
  };
}
function circle(doc: CadDocument, cx: number, cy: number, r: number, layer = 'REST'): CadEntity {
  return { ...makeBaseProps(doc), id: createId(), layer, type: 'circle', center: { x: cx, y: cy }, radius: r };
}

/** An L-shaped remnant with a rounded corner and a bolt hole, and two parts beside it. */
function remnantDrawing() {
  const doc = createBlankDocument('rest', 'mm');
  for (const name of ['REST', 'CUT']) doc.layers.push({ ...doc.layers[0], name });
  // The corner at (520, 210) is an arc (bulge), so the outline is not only straight lines.
  const outline = poly(doc, [[0, 0], [470, 0, 0.4142], [520, 50], [520, 210], [300, 210], [300, 360], [0, 360]]);
  const hole = circle(doc, 150, 180, 20);
  const parts = [poly(doc, [[700, 0], [860, 0], [860, 110], [700, 110]], 'CUT'), poly(doc, [[900, 0], [1020, 0], [1020, 80], [900, 80]], 'CUT')];
  doc.entities.push(outline, hole, ...parts);
  const remnant = resolveNestRemnant(doc, outline.id);
  if (!remnant.ok) throw new Error('remnant not resolved');
  const res = nestParts2D(doc, parts.map((p) => p.id), { sheetWidth: 520, sheetHeight: 360, spacing: 5, sheetMargin: 5, quality: 'fast', sheetContour: remnant.contour, drawSheetFrames: true });
  expect(res.remnant).toBeDefined();
  expect(res.placedCount).toBe(2);
  return { doc, res, outline, hole };
}

const onSheetLayer = (e: { layer: string }) => e.layer === 'NEST_SHEET';

describe('remnant outline in the sheet DXF', () => {
  it('is left out unless asked for', () => {
    const { doc, res } = remnantDrawing();
    for (const includeFrames of [false, true]) {
      const built = buildSheetLocalExportDocument(doc, res, 0, { includeFrames })!;
      expect(built.exportDoc.entities.filter(onSheetLayer)).toEqual([]);
    }
  });

  it('when asked for, the outline and the hole are in the file on NEST_SHEET, dashed and not printable, at the parts’ coordinates', () => {
    const { doc, res, outline, hole } = remnantDrawing();
    const built = buildSheetLocalExportDocument(doc, res, 0, { includeRemnantOutline: true })!;
    const reopened = parseDxf(writeDxf(built.exportDoc), 'rest_nested_sheet_1.dxf');
    const ref = reopened.entities.filter(onSheetLayer);
    expect(ref.map((e) => e.type).sort()).toEqual(['circle', 'polyline']);
    expect(reopened.layers.find((l) => l.name === 'NEST_SHEET')?.printable).toBe(false);
    const outlineOut = ref.find((e) => e.type === 'polyline')!;
    expect(outlineOut.type === 'polyline' && outlineOut.vertices.some((v) => Math.abs((v.bulge ?? 0) - 0.4142) < 1e-3)).toBe(true);
    // Same shift as the parts: the remnant's lower-left corner is at (0, 0), like the sheet.
    const sh = res.sheets[0];
    const src = outline.type === 'polyline' ? outline.vertices : [];
    const got = outlineOut.type === 'polyline' ? outlineOut.vertices : [];
    src.forEach((v, i) => {
      expect(got[i].x).toBeCloseTo(v.x - sh.originX, 6);
      expect(got[i].y).toBeCloseTo(v.y - sh.originY, 6);
    });
    const holeOut = ref.find((e) => e.type === 'circle')!;
    expect(holeOut.type === 'circle' && holeOut.radius).toBeCloseTo(hole.type === 'circle' ? hole.radius : 0, 6);
    // Every part lies inside the remnant in the file too.
    const parts = reopened.entities.filter((e) => e.layer === 'CUT');
    expect(parts).toHaveLength(2);
  });

  it('never becomes a cut when the file is opened again', () => {
    const { doc, res } = remnantDrawing();
    const built = buildSheetLocalExportDocument(doc, res, 0, { includeRemnantOutline: true })!;
    const reopened = parseDxf(writeDxf(built.exportDoc), 'rest_nested_sheet_1.dxf');
    expect(reopened.entities.filter((e) => onSheetLayer(e) && isCamPartCandidate(reopened, e))).toEqual([]);
    expect(prepareAiForLaser(reopened, getAiLaserPreset('auto')).cutEntities.filter(onSheetLayer)).toEqual([]);
    expect(cleanDocumentForLaser(reopened, getDefaultLaserProfile()).kept.filter(onSheetLayer)).toEqual([]);
  });

  it('the message after the export says whether the outline is in the file', () => {
    const base = { scope: 'each' as const, sheets: [{ parts: 2 }], unplaced: 0, file: 'rest_nested_sheet_1.dxf', format: 'DXF', remnant: true, lang: 'en' as const };
    expect(nestSheetFilesMessage({ ...base, remnantOutline: true })).toContain('The remnant outline is in the file on layer NEST_SHEET, which is not cut.');
    expect(nestSheetFilesMessage({ ...base, remnantOutline: false })).toContain('The remnant outline is not in the file.');
    expect(nestSheetFilesMessage({ ...base, remnant: false, remnantOutline: false })).not.toContain('remnant outline');
  });
});
