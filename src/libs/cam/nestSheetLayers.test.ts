/**
 * The sheet edge (NEST_SHEET) and the labels (NEST_LABELS) of a 2D Nesting sheet DXF are reference only. When that
 * file is opened again in Desk2D, no tool may cut them: 2D Nesting, CNC / CAM, Illustrator → Laser (Laser Studio),
 * Laser Clean, the Pre-Export Check and the PDF. Only the parts are cut.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type PolylineEntity } from '@core/index';
import { createZipArchive } from '@export/zipPackager';
import { readZipArchiveEntries } from '@export/dataLinkOps';
import { parseDxf, writeDxf } from '@dxf/index';
import {
  buildSheetLocalExportDocument, extractNestableParts, highQualityProbeOptions, isNonCuttingLayer, nestParts2D, savesWholeSheet,
} from './nestingEngine';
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

function twelvePlates() {
  const doc = createBlankDocument('plates', 'mm');
  doc.layers.push({ ...doc.layers[0], name: 'CUT' });
  doc.entities.push(rect(doc, 0, 0, 240, 140));
  for (const center of [{ x: 30, y: 35 }, { x: 210, y: 105 }]) {
    doc.entities.push({ ...makeBaseProps(doc), id: createId(), layer: 'CUT', type: 'circle', center, radius: 7 });
  }
  const ids = doc.entities.map((e) => e.id);
  const [part] = extractNestableParts(doc, ids, { groupHoles: true }).parts;
  const options = {
    sheetWidth: 600, sheetHeight: 400, spacing: 5, sheetMargin: 5, groupHoles: true,
    allowedRotationsDeg: [0, 90, 180, 270], quantities: { [part.id]: 12 },
    origin: { x: 1300, y: 90 }, quality: 'balanced' as const,
  };
  const result = nestParts2D(doc, ids, options);
  expect(result.sheets.map((s) => s.placedCount)).toEqual([4, 4, 4]);
  expect(result.utilizationPct).toBeCloseTo(55.5, 1);
  return { doc, ids, options, result };
}

it('offers a bounded High preview for the same twelve drilled plates only when it saves a sheet', () => {
  const { doc, ids, options, result } = twelvePlates();
  const high = nestParts2D(doc, ids, { ...options, quality: 'high' });
  expect(high.sheetsUsed).toBe(2);
  expect(high.utilizationPct).toBeCloseTo(83.2, 1);
  // The host may be busy. Budget eligibility is tested with a fixed, measured-duration input.
  const quick = { ...result, durationMs: 30 };
  const probe = highQualityProbeOptions(options, quick, 12);
  expect(probe?.quality).toBe('high');
  expect(probe?.timeBudgetMs).toBeLessThanOrEqual(250);
  expect(savesWholeSheet(result, high)).toBe(true);
  expect(savesWholeSheet(result, result)).toBe(false);
  expect(savesWholeSheet(result, { ...high, placedCount: 11 })).toBe(false);
  expect(highQualityProbeOptions(options, { ...quick, placedCount: 1000 }, 1000)).toBeNull();
  expect(highQualityProbeOptions(options, { ...quick, durationMs: 500 }, 12)).toBeNull();
  expect(highQualityProbeOptions({ ...options, quality: 'fast' }, quick, 12)?.quality).toBe('high');
  expect(savesWholeSheet(result, { ...high, timedOut: true })).toBe(false);
  expect(highQualityProbeOptions(options, { ...result, sheetsUsed: 1 }, 12)).toBeNull();
  expect(highQualityProbeOptions({ ...options, fillSheet: true }, result, 12)).toBeNull();
  expect(highQualityProbeOptions({ ...options, quality: 'high' }, result, 12)).toBeNull();
});

it.each(['single', 'zip', 'combined'])('reopens %s studio DXF with a numbered non-cutting frame for each sheet', (mode) => {
  const { doc, result } = twelvePlates();
  const file = (sheet: number | 'all') => writeDxf(buildSheetLocalExportDocument(doc, result, sheet, {
    includeFrames: true, includeSheetNumber: true, lang: 'da',
  })!.exportDoc);
  const files = mode === 'zip'
    ? [...readZipArchiveEntries(createZipArchive(result.sheets.map((s) => ({
        name: `sheet_${s.sheetIndex + 1}.dxf`, data: file(s.sheetIndex),
      })))).values()].map((data) => new TextDecoder().decode(data))
    : [file(mode === 'single' ? 1 : 'all')];
  expect(files).toHaveLength(mode === 'zip' ? 3 : 1);
  files.forEach((data, i) => {
    const reopened = parseDxf(data);
    const numbers = mode === 'combined' ? [1, 2, 3] : [mode === 'single' ? 2 : i + 1];
    const frames = reopened.entities.filter((e) => e.type === 'polyline' && e.layer === 'NEST_SHEET');
    expect(frames).toHaveLength(numbers.length);
    const labels = reopened.entities.filter((e) => e.type === 'text' && e.layer === 'NEST_LABELS');
    expect(labels).toHaveLength(numbers.length);
    numbers.forEach((n, j) => {
      const frame = frames[j], label = labels[j];
      if (frame.type !== 'polyline' || label.type !== 'text') throw new Error('missing references');
      const x = frame.vertices[0].x;
      if (!j) expect(x).toBeCloseTo(0);
      expect(frame.closed).toBe(true);
      expect(frame.vertices[2]).toMatchObject({ x: x + 600, y: 400 });
      expect(label.text).toBe(`Plade ${n}`);
      expect(label.position.x).toBeCloseTo(x);
      expect(label.position.y).toBeGreaterThan(400);
    });
    for (const name of REFERENCE_LAYERS) expect(reopened.layers.find((l) => l.name === name)?.printable).toBe(false);
    expect(reopened.entities.filter((e) => isCamPartCandidate(reopened, e))).toHaveLength(12 * numbers.length);
    expect(cleanDocumentForLaser(reopened, getDefaultLaserProfile()).kept.filter((e) => onReference(e.layer))).toEqual([]);
  });
});
