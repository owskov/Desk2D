import { describe, expect, it } from 'vitest';
import {
  CadDocument,
  createBlankDocument,
  createId,
  CUSTOM_PROPERTY_MAX_COUNT,
  CUSTOM_PROPERTY_MAX_VALUE_LEN,
  entityBBox,
  makeBaseProps,
  sanitizeCustomProperties,
  translateEntity,
  type PreferenceStorageLike,
} from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import {
  analyzeSplitParts,
  applySplitTextCleanupToDocument,
  planSplitPartRemoval,
  buildSplitBomAndManifest,
  buildSplitPartDocument,
  buildSplitPartsExportBatch,
  cleanCadAnnotationText,
  closeOutlineGaps,
  compileSafeUserRegex,
  countSplitCleanupTargets,
  createDefaultSplitProfile,
  deserializeProject,
  escapeCsvCell,
  exportDocumentToSvg,
  parsePartMetadataFromTexts,
  previewSplitCleanupTexts,
  readCustomSplitProfiles,
  readZipArchiveEntries,
  remapOverridesAfterMerge,
  remapSplitStateToRedetectedParts,
  sameSplitGapDialogState,
  getSplitAnalysisProfileKey,
  SPLIT_ANALYSIS_PROFILE_FIELDS,
  splitAnalysisSettingsOf,
  splitGapLinesDetected,
  splitGapUndoOf,
  splitGapUndoPartIds,
  type SplitGapCloseStep,
  type SplitGapDialogState,
  renderSplitFileNameStem,
  renderSplitTemplate,
  resolveSplitPartsForExport,
  serializeProject,
  type SplitManualOverrides,
  type SplitPartUserEdit,
  validateSplitProfile,
  writeCustomSplitProfiles,
} from './index';
import { cpuNow } from '../../test-support/cpuTime';

function addRect(
  doc: CadDocument,
  x: number,
  y: number,
  w: number,
  h: number,
  layer = '0',
): string {
  const id = createId();
  doc.entities.push({
    ...makeBaseProps(doc),
    id,
    layer,
    type: 'polyline',
    closed: true,
    vertices: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
  });
  return id;
}

function addCircle(
  doc: CadDocument,
  cx: number,
  cy: number,
  radius: number,
  layer = '0',
): string {
  const id = createId();
  doc.entities.push({
    ...makeBaseProps(doc),
    id,
    layer,
    type: 'circle',
    center: { x: cx, y: cy },
    radius,
  });
  return id;
}

function addText(
  doc: CadDocument,
  x: number,
  y: number,
  text: string,
  layer = 'TEXT',
  height = 8,
): string {
  const id = createId();
  doc.entities.push({
    ...makeBaseProps(doc),
    id,
    layer,
    type: 'text',
    position: { x, y },
    text,
    height,
    rotation: 0,
    align: 'left',
  });
  return id;
}

function makeMemoryStorage(): PreferenceStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (k) => (map.has(k) ? map.get(k)! : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
  };
}

describe('Split Parts Studio Engine (SPLITPARTS)', () => {
  describe('order sheet after moving text to properties', () => {
    const profile = createDefaultSplitProfile();
    function sheet(layer = '0', textLayer = '0') {
      const doc = createBlankDocument('Plates', 'mm');
      addRect(doc, 0, 0, 100, 60, layer);
      addText(doc, 5, 25, 'Pos 101 S235 5mm 4 stk', textLayer, 4);
      addRect(doc, 160, 0, 100, 60, layer);
      addText(doc, 165, 25, 'Pos 102 S355 8mm 3 stk', textLayer, 4);
      return doc;
    }

    function csv(doc: CadDocument) {
      return buildSplitPartsExportBatch(doc, analyzeSplitParts(doc, profile), profile).bomCsv!.content;
    }

    it.each([
      ['f2d', '0', '0'], ['dxf', '0', '0'],
      ['f2d', 'CUT', 'TEXT'], ['dxf', 'CUT', 'TEXT'],
    ])('restores the same CSV from %s with contours on %s and labels on %s', (format, layer, textLayer) => {
      const doc = sheet(layer, textLayer);
      const before = csv(doc);
      expect(before).toContain(';S235;5mm;4;100;60;Pos 101 S235 5mm 4 stk');
      expect(before).toContain(';S355;8mm;3;100;60;Pos 102 S355 8mm 3 stk');
      const cleaned = applySplitTextCleanupToDocument(doc, analyzeSplitParts(doc, profile), profile);
      expect(cleaned.affectedTextCount).toBe(2);
      const reopened = format === 'f2d'
        ? deserializeProject(serializeProject(cleaned.doc), 'Plates.f2d')
        : parseDxf(writeDxf(cleaned.doc), 'Plates');
      expect(reopened.entities.map(e => e.type)).toEqual(['polyline', 'polyline']);
      expect(reopened.customProperties?.SplitPart_01).toContain('S235');
      expect(reopened.customProperties?.SplitPart_02).toContain('S355');
      expect(csv(reopened)).toBe(before);
    });

    it('prefers a new label and restores the other plate by contour even in a selection', () => {
      const doc = sheet();
      const clean = applySplitTextCleanupToDocument(doc, analyzeSplitParts(doc, profile), profile).doc;
      addText(clean, 5, 25, 'Pos 103 S275 6mm 9 stk', '0', 4);
      expect(csv(clean)).toContain(';S275;6mm;9;');
      expect(csv(clean)).toContain(';S355;8mm;3;');
      const selected = analyzeSplitParts(clean, profile, { entityIds: [clean.entities[1].id] });
      expect(buildSplitPartsExportBatch(clean, selected, profile).bomCsv!.content).toContain(';S355;8mm;3;');
    });

    it('keeps edited fields with a scoped plate when its identical neighbour still has text', () => {
      const doc = sheet();
      const selected = analyzeSplitParts(doc, profile, { entityIds: [doc.entities[2].id] });
      const clean = applySplitTextCleanupToDocument(doc, selected, profile, {
        [selected.parts[0].id]: { partName: 'Right', quantity: 7, freeFieldValue: 'Deburr' },
      }).doc;
      const reopened = parseDxf(writeDxf(clean), 'Plates');
      const rows = csv(reopened);
      expect(rows).toContain(';101;S235;5mm;4;100;60;Pos 101 S235 5mm 4 stk');
      expect(rows).toContain(';Right;S355;8mm;7;100;60;Deburr');
    });
  });

  it('limits selection metadata to the chosen part, including a nearby label but no other sheet defaults', () => {
    const doc = createBlankDocument('Sheet', 'mm');
    const plate = addRect(doc, 0, 0, 100, 60);
    const label = addText(doc, 10, -8, 'B-201');
    addRect(doc, 0, 150, 100, 60);
    const other = addText(doc, 10, 140, 'L-301');
    addText(doc, 0, -180, 'ALL PARTS: S355 8mm');
    const profile = createDefaultSplitProfile();
    for (const entityIds of [[plate], [plate, label, other]]) {
      const analysis = analyzeSplitParts(doc, profile, { entityIds });
      expect(analysis.texts.map(t => t.id)).toEqual([label]);
      expect(analysis.sheetDefaults).toBeUndefined();
      expect(analysis.parts[0].parsed.material).toBe('');
      expect(analysis.unassignedTextIds).toEqual([]);
    }
    expect(analyzeSplitParts(doc, profile).texts).toHaveLength(3);
  });

  it('does not borrow drawing-level properties from an identical unselected plate', () => {
    const doc = createBlankDocument('Sheet', 'mm');
    const chosen = addRect(doc, 0, 0, 100, 60);
    addRect(doc, 160, 0, 100, 60);
    doc.customProperties = {
      PartName: 'L-301', Material: 'S355', PartSize: '100 x 60 mm', SourceDrawing: 'Stock', PartInfo: 'Pos 301 Stock',
    };
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile, { entityIds: [chosen] });
    const [item] = resolveSplitPartsForExport(doc, analysis, profile);
    expect(item.partName).toBe('Part_01');
    expect(item.material).toBe('');
    expect(item.freeFieldValue).not.toContain('Stock');
  });

  it('names the tab document after the resolved file including template and collision suffix', () => {
    const doc = createBlankDocument('Sheet', 'mm');
    addRect(doc, 0, 0, 100, 60);
    addRect(doc, 150, 0, 100, 60);
    const profile = createDefaultSplitProfile();
    profile.fileNameTemplate = 'Job.12_{qty}x';
    const batch = buildSplitPartsExportBatch(doc, analyzeSplitParts(doc, profile), profile);
    expect(new Set(batch.artifacts.map(a => a.serialized.fileName)).size).toBe(2);
    for (const a of batch.artifacts) {
      expect(a.doc.name + '.dxf').toBe(a.serialized.fileName);
      expect(a.doc.layouts).toEqual([]);
      expect(writeDxf(a.doc)).not.toMatch(/\nVIEWPORT\r?\n/);
    }
  });

  it('removes each complete checked part with holes and labels or changes nothing', () => {
    const doc = createBlankDocument('Sheet', 'mm');
    const plate = addRect(doc, 0, 0, 100, 60);
    const hole = addCircle(doc, 50, 30, 8);
    const label = addText(doc, 10, -8, 'B-201');
    const other = addRect(doc, 160, 0, 100, 60);
    const stock = addText(doc, 170, -8, 'L-301');
    const profile = createDefaultSplitProfile();
    const sheet = analyzeSplitParts(doc, profile);
    const plan = (entityIds: string[]) => planSplitPartRemoval(doc,
      resolveSplitPartsForExport(doc, analyzeSplitParts(doc, profile, { entityIds }), profile), sheet);
    expect(plan([plate]).blocked).toBe(true);
    const removal = plan([plate, hole]);
    expect(removal.blocked).toBe(false);
    expect(removal.geometryCount).toBe(2);
    expect(removal.textCount).toBe(1);
    const after = removal.apply(doc);
    expect(after.entities).toEqual(doc.entities.filter(e => [other, stock].includes(e.id)));
    expect(deserializeProject(serializeProject(after), 'stock.f2d').entities.map(e => e.id)).toEqual([other, stock]);
    expect(plan([plate]).apply(doc)).toBe(doc);
    expect(doc.entities.map(e => e.id)).toEqual([plate, hole, label, other, stock]);
    const checked = resolveSplitPartsForExport(doc, sheet, profile, {
      [sheet.parts.find(p => p.entityIds.includes(other))!.id]: { enabled: false },
    });
    expect(planSplitPartRemoval(doc, checked, sheet).apply(doc).entities).toEqual(after.entities);
    expect(removal.apply(after)).toBe(after);
    doc.layers[0].locked = true;
    expect(plan([plate, hole]).blocked).toBe(true);
  });

  it('protects a bottom-left title block and a detached material heading after filtering the frame layer', () => {
    const doc = createBlankDocument('Mixed sheet', 'mm');
    addRect(doc, -40, -110, 380, 230, 'RAMME');
    addRect(doc, -35, -105, 130, 40);
    addText(doc, -25, -80, 'Kunde: Testfirma', 'RAMME', 4);
    addText(doc, -25, -97, 'Skala 1:1', '0', 4);
    const plate = addRect(doc, 0, 0, 120, 80);
    const labelOnFrameLayer = addText(doc, 5, -18, 'Pos.101 - Bundplade - S355 8mm - 4 stk', 'RAMME', 4);
    const selectedLabel = addText(doc, 5, -10, '4 stk', 'TEXT', 4);
    const partNote = addText(doc, 10, 15, 'NOTE: DRILL THIS PART ONLY', 'TEXT', 4);
    const sheetHeading = addText(doc, 8, -30, 'MATERIALE S235 8 MM', 'TEXT', 4);
    const profile = createDefaultSplitProfile();
    const full = analyzeSplitParts(doc, profile);
    expect(full.parts).toHaveLength(1);
    expect(full.parts[0].parsed.partName).toBe('101 Bundplade');
    expect(full.parts[0].textIds).toContain(labelOnFrameLayer);
    expect(full.parts[0].textIds).toContain(partNote);
    expect(full.unassignedTextIds).toContain(sheetHeading);

    profile.excludedLayers.push('RAMME');
    for (const entityIds of [undefined, [plate, selectedLabel, partNote]]) {
      const selected = analyzeSplitParts(doc, profile, { entityIds });
      expect(selected.parts).toHaveLength(1);
      if (entityIds) expect(selected.texts.map(t => t.id)).not.toContain(sheetHeading);
      else expect(selected.unassignedTextIds).toContain(sheetHeading);
      const parts = resolveSplitPartsForExport(doc, selected, profile);
      const preview = previewSplitCleanupTexts(doc, parts, Boolean(entityIds));
      expect(preview.map(({ id }) => id).sort()).toEqual([partNote, selectedLabel].sort());
    }
  });

  it('protects the title boxes of both sheets when the frame layer is excluded', () => {
    const doc = createBlankDocument('Two filtered sheets', 'mm');
    const plates: string[] = [];
    const labels: string[] = [];
    for (const [sheetIndex, x] of [0, 500].entries()) {
      addRect(doc, x, 0, 420, 297, 'RAMME');
      addRect(doc, x + 250, 8, 160, 40);
      addText(doc, x + 255, 13, 'Kunde: Testfirma', 'RAMME', 4);
      addText(doc, x + 255, 29, 'Skala 1:1', '0', 4);
      plates.push(addRect(doc, x + 260, 64, 100, 60));
      labels.push(addText(doc, x + 265, 55, `Pos ${sheetIndex + 1} Plade 5mm`, 'TEXT', 4));
    }
    const profile = createDefaultSplitProfile();
    profile.excludedLayers.push('RAMME');
    const analysis = analyzeSplitParts(doc, profile);
    expect(analysis.parts.map(({ entityIds }) => entityIds)).toEqual(plates.map((id) => [id]));
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual([
      '1_Plade_5mm_1x.dxf', '2_Plade_5mm_1x.dxf',
    ]);
    expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), false)
      .map(({ id }) => id)).toEqual(labels);
  });

  it('keeps title text in a filtered or unselected frame-layer box out of an adjacent part', () => {
    const doc = createBlankDocument('Frame-layer title box', 'mm');
    addRect(doc, 0, 0, 300, 200, 'RAMME');
    addRect(doc, 175, 8, 115, 40, 'RAMME');
    addText(doc, 180, 16, 'Kunde: Testfirma', 'RAMME', 4);
    addText(doc, 180, 25, 'Skala 1:1', 'TEXT', 4);
    addText(doc, 180, 34, 'Maskinstel', 'TEXT', 4);
    const plate = addRect(doc, 185, 57, 100, 60);
    const label = addText(doc, 185, 119, 'Pos 103 Plade 5mm', 'TEXT', 4);
    for (const onlySelection of [false, true]) {
      const profile = createDefaultSplitProfile();
      if (!onlySelection) profile.excludedLayers.push('RAMME');
      const analysis = analyzeSplitParts(doc, profile, { entityIds: onlySelection ? [plate] : undefined });
      expect(analysis.parts.map(({ textIds }) => textIds)).toEqual([[label]]);
      const preview = previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), onlySelection);
      expect(preview.map(({ id }) => id)).toEqual([label]);
    }
  });

  it.each(['off', 'frozen', 'selection'])('protects the title box when frame geometry is out of view (%s)', (mode) => {
    const doc = createBlankDocument('Hidden frame', 'mm');
    doc.layers.push({ ...doc.layers[0], name: 'RAMME', visible: mode !== 'off', frozen: mode === 'frozen' });
    addRect(doc, 0, 0, 420, 297, mode === 'selection' ? '0' : 'RAMME');
    addRect(doc, 260, 5, 155, 40, 'RAMME');
    const title = [addText(doc, 300, 25, 'Skala 1:1'), addText(doc, 300, 35, 'Maskinstel')];
    const plate = addRect(doc, 300, 53, 100, 60);
    const label = addText(doc, 300, 117, 'Pos 103 Lasche 5mm');
    const profile = createDefaultSplitProfile();
    const selection = mode === 'selection';
    const analysis = analyzeSplitParts(doc, profile, selection ? { entityIds: [plate] } : {});
    const parts = resolveSplitPartsForExport(doc, analysis, profile);
    expect(parts.map(({ fileName }) => fileName)).toEqual(['103_Lasche_5mm_1x.dxf']);
    expect(previewSplitCleanupTexts(doc, parts, selection).map(({ id }) => id)).toEqual([label]);
    const cleaned = applySplitTextCleanupToDocument(doc, analysis, profile);
    expect(cleaned.doc.entities.map(({ id }) => id)).toEqual(expect.arrayContaining(title));
  });

  it.each(['off', 'frozen', 'filter'])('recognizes a layer-zero sheet from a closed title box on RAMME (%s)', (mode) => {
    const doc = createBlankDocument('Layer-zero outer sheet', 'mm');
    doc.layers.push({ ...doc.layers[0], name: 'RAMME', visible: mode !== 'off', frozen: mode === 'frozen' });
    addRect(doc, 0, 0, 420, 297);
    addRect(doc, 260, 5, 155, 40, 'RAMME');
    addText(doc, 265, 13, 'Kunde: Testfirma');
    addText(doc, 265, 21, 'Skala 1:1');
    addText(doc, 265, 29, 'Materiale: S235');
    addText(doc, 265, 37, 'Tykkelse: 3 mm');
    const plate = addRect(doc, 300, 53, 100, 60);
    const label = addText(doc, 300, 117, 'Pos 1 Plade S355 8mm 4 stk');
    const profile = createDefaultSplitProfile();
    if (mode === 'filter') profile.excludedLayers.push('RAMME');
    const analysis = analyzeSplitParts(doc, profile);
    expect(analysis.parts.map(({ entityIds }) => entityIds)).toEqual([[plate]]);
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['1_Plade_S355_8mm_4x.dxf']);
    expect(batch.bomCsv?.content).toContain(';S355;8mm;4;100;60;');
    expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), false).map(({ id }) => id)).toEqual([label]);
  });

  it.each(['RAMME', 'TITLEBLOCK'])('protects a title box with one field next to the plate label (%s)', (layer) => {
    const doc = createBlankDocument('Title and nearby plate', 'mm');
    addRect(doc, 0, 0, 420, 297, 'RAMME');
    addRect(doc, 260, 5, 155, 40, layer);
    const title = [addText(doc, 265, 13, 'Skala 1:1'), addText(doc, 265, 21, 'Materiale: S235')];
    const plate = addRect(doc, 260, 62, 100, 60);
    const label = addText(doc, 265, 55, 'Pos 1 Plade S355 8mm 4 stk', 'TEXT', 4);
    const profile = createDefaultSplitProfile();
    for (const entityIds of [undefined, [plate]]) {
      const analysis = analyzeSplitParts(doc, profile, { entityIds });
      const parts = resolveSplitPartsForExport(doc, analysis, profile);
      expect(parts.map(({ fileName }) => fileName)).toEqual(['1_Plade_S355_8mm_4x.dxf']);
      expect(previewSplitCleanupTexts(doc, parts, Boolean(entityIds)).map(({ id }) => id)).toEqual([label]);
      expect(applySplitTextCleanupToDocument(doc, analysis, profile).doc.entities.map(({ id }) => id))
        .toEqual(expect.arrayContaining(title));
    }
  });

  it.each([
    ['RAMME', 'Part No.: 4711'], ['TITLEBLOCK', 'Part No.: 4711'],
    ['RAMME', 'Part No. AB-4711'], ['RAMME', 'Item No. BRK-01'], ['RAMME', 'Pos. nr. A1'],
  ])('keeps a dedicated number field in the title box (%s, %s)', (layer, numberField) => {
    const doc = createBlankDocument('Part number in title box', 'mm');
    addRect(doc, 0, 0, 420, 297, 'RAMME');
    addRect(doc, 260, 5, 155, 40, layer);
    addText(doc, 265, 13, 'CUSTOMER');
    addText(doc, 325, 13, 'ACME');
    addText(doc, 265, 21, numberField);
    addRect(doc, 100, 85, 100, 60);
    const label = addText(doc, 105, 78, 'Pos 1 Plade S355 8mm 4 stk', 'TEXT', 4);
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);
    const parts = resolveSplitPartsForExport(doc, analysis, profile);
    expect(parts.map(({ fileName }) => fileName)).toEqual(['1_Plade_S355_8mm_4x.dxf']);
    expect(previewSplitCleanupTexts(doc, parts, false).map(({ id }) => id)).toEqual([label]);
  });

  it('recognizes a title block that shares sheet edges regardless of the initial vertex', () => {
    const doc = createBlankDocument('Shared sheet edges', 'mm');
    addRect(doc, 0, 0, 300, 200);
    const titleId = addRect(doc, 180, 0, 120, 40);
    addText(doc, 185, 10, 'Kunde: Testfirma', '0', 4);
    addText(doc, 185, 26, 'Skala 1:1', '0', 4);
    addText(doc, 240, 26, 'Dwg: 2026-117', '0', 4);
    addText(doc, 240, 10, 'Emne: Maskinstel', '0', 4);
    const plate = addRect(doc, 35, 100, 120, 60);
    const label = addText(doc, 40, 90, 'Pos 101 Bundplade 4mm 2 stk', 'TEXT', 4);
    const title = doc.entities.find(({ id }) => id === titleId);
    if (title?.type !== 'polyline') throw new Error('Expected title polyline');
    const original = title.vertices.slice();
    const profile = createDefaultSplitProfile();
    for (let start = 0; start < original.length; start++) {
      title.vertices = [...original.slice(start), ...original.slice(0, start)];
      const analysis = analyzeSplitParts(doc, profile);
      expect(analysis.parts.map(({ entityIds, textIds }) => ({ entityIds, textIds })))
        .toEqual([{ entityIds: [plate], textIds: [label] }]);
    }
  });

  it.each(['two lines', 'open polyline', 'layer-zero lines', 'extra vertices', 'two polylines', 'split lines', 'three sides', 'vertical tee', 'horizontal tee'])(
    'protects metadata in an open title corner (%s)', (encoding) => {
    const doc = createBlankDocument('Open title block', 'mm');
    const layer = encoding === 'layer-zero lines' ? '0' : 'RAMME';
    addRect(doc, 0, 0, 420, 297, layer);
    const [foot, join, side] = [{ x: 260, y: 0 }, { x: 260, y: 40 }, { x: 420, y: 40 }];
    const midpoint = { x: 260, y: 20 };
    const addOpenPolyline = (vertices: typeof foot[]) => doc.entities.push({
      ...makeBaseProps(doc), id: createId(), type: 'polyline', layer, closed: false, vertices,
    });
    const addLine = (p1: typeof foot, p2: typeof foot) => doc.entities.push({
      ...makeBaseProps(doc), id: createId(), type: 'line', layer, p1, p2,
    });
    switch (encoding) {
      case 'open polyline': addOpenPolyline([foot, join, side]); break;
      case 'extra vertices': addOpenPolyline([foot, midpoint, midpoint, join, side]); break;
      case 'three sides': addOpenPolyline([foot, join, side, { x: side.x, y: foot.y }]); break;
      case 'two polylines': addOpenPolyline([foot, join]); addOpenPolyline([join, side]); break;
      case 'split lines': addLine(foot, midpoint); addLine(midpoint, join); addLine(join, side); break;
      case 'vertical tee': addLine(foot, join); addLine(join, side); addLine(join, { x: 260, y: 55 }); break;
      case 'horizontal tee': addLine(foot, join); addLine(join, side); addLine({ x: 245, y: 40 }, join); break;
      default: addLine(foot, join); addLine(join, side);
    }
    const titleTextIds = [addText(doc, 265, 33, 'Materiale: S235', layer, 4),
      addText(doc, 265, 23, 'Tykkelse: 3 mm', 'TEXT', 4), addText(doc, 265, 13, 'Antal: 1', '0', 4)];
    if (layer === '0') {
      titleTextIds.push(addText(doc, 340, 23, 'Skala 1:1', layer, 4), addText(doc, 340, 13, 'Kunde: Testfirma', layer, 4));
    }
    const plate = addRect(doc, 300, 48, 100, 60);
    const label = addText(doc, 300, 112, 'Pos 1 Plade S355 8mm 4 stk', 'TEXT', 4);
    for (const mode of ['drawing', 'selection', 'filter']) {
      const profile = createDefaultSplitProfile();
      if (mode === 'filter') profile.excludedLayers.push('RAMME');
      const selection = mode === 'selection';
      const analysis = analyzeSplitParts(doc, profile, selection ? { entityIds: [plate, label] } : {});
      expect(analysis.parts.map(({ entityIds }) => entityIds)).toEqual([[plate]]);
      const parts = resolveSplitPartsForExport(doc, analysis, profile);
      const batch = buildSplitPartsExportBatch(doc, analysis, profile);
      expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['1_Plade_S355_8mm_4x.dxf']);
      expect(batch.bomCsv?.content).toContain(';S355;8mm;4;');
      expect(previewSplitCleanupTexts(doc, parts, selection).map(({ id }) => id)).toEqual([label]);
      const cleaned = applySplitTextCleanupToDocument(doc, analysis, profile);
      expect(cleaned.doc.entities.map(({ id }) => id)).toEqual(expect.arrayContaining(titleTextIds));
    }
  });

  it.each(['RAMME', '0'])('keeps part-number fields and an adjoining parts list in the sheet (%s)', (layer) => {
    const doc = createBlankDocument('Title and parts list', 'mm');
    addRect(doc, 0, 0, 420, 297, layer);
    addRect(doc, 260, 5, 155, 40, layer);
    addRect(doc, 260, 45, 155, 30, layer);
    const sheetTexts = [
      addText(doc, 265, 12, 'Customer: ACME', layer, 4), addText(doc, 265, 21, 'Scale 1:1', layer, 4),
      addText(doc, 265, 31, 'Part No.: 4711', layer, 4),
      addText(doc, 265, 70, 'Betegnelse', layer, 4), addText(doc, 330, 70, 'Materiale', layer, 4),
      addText(doc, 380, 70, 'Antal', layer, 4),
      addText(doc, 265, 60, 'Pos 2 Bundplade S235 3mm 2 stk', layer, 4),
      addText(doc, 265, 51, 'Pos 3 Lasche S235 3mm 6 stk', layer, 4),
    ];
    const plate = addRect(doc, 100, 85, 100, 60);
    const label = addText(doc, 105, 78, 'Pos 1 Plade S355 8mm 4 stk');
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);
    expect(analysis.parts.map(({ entityIds }) => entityIds)).toEqual([[plate]]);
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['1_Plade_S355_8mm_4x.dxf']);
    expect(batch.bomCsv?.content).toContain(';S355;8mm;4;');
    const parts = resolveSplitPartsForExport(doc, analysis, profile);
    expect(previewSplitCleanupTexts(doc, parts, false).map(({ id }) => id)).toEqual([label]);
    expect(applySplitTextCleanupToDocument(doc, analysis, profile).doc.entities.map(({ id }) => id))
      .toEqual(expect.arrayContaining(sheetTexts));
  });

  it.each([
    'text', 'mtext', 'leader', 'inside text', 'square cutout', 'standalone', 'duplicate', 'mtext above', 'text left', 'part number',
    'standalone center', 'standalone repeated center', 'inside part number', 'inside position number', 'face leader',
  ])('keeps the plate, cutout and marking with one position (%s)', (kind) => {
    const doc = createBlankDocument('Corner plate with hole', 'mm');
    if (!kind.startsWith('standalone')) addRect(doc, 0, 0, 420, 297, 'RAMME');
    const plate = addRect(doc, 20, 215, 100, 60, 'RAMME');
    const square = ['square cutout', 'standalone center', 'standalone repeated center', 'inside part number', 'inside position number', 'face leader'].includes(kind);
    const hole = square ? addRect(doc, 68, 238, 10, 10, 'RAMME') : kind === 'inside text' ?
      addCircle(doc, 70, 245, 8, 'RAMME') : addCircle(doc, 33, 225, 5, 'RAMME');
    const line = createId();
    doc.entities.push({ ...makeBaseProps(doc), id: line, layer: 'RAMME', type: 'line', p1: { x: 28, y: 250 }, p2: { x: 46, y: 268 } });
    const text = 'Pos 7 Plade S235 5mm 2 stk';
    let label: string;
    if (kind === 'mtext' || kind === 'mtext above') {
      label = createId();
      doc.entities.push({ ...makeBaseProps(doc), id: label, type: 'mtext', layer: 'RAMME',
        position: { x: 25, y: kind === 'mtext above' ? 293.2 : 208 },
        text: 'Pos 7 Plade\\PS235 5mm\\P2 stk', height: 4, width: 120, lineSpacing: 1.35, rotation: 0 });
    } else if (kind === 'leader' || kind === 'face leader') {
      label = createId();
      const points = kind === 'leader' ? [{ x: 35, y: 215 }, { x: 35, y: 195 }, { x: 60, y: 195 }] :
        [{ x: 65, y: 245 }, { x: 140, y: 245 }, { x: 155, y: 245 }];
      doc.entities.push({ ...makeBaseProps(doc), id: label, type: 'leader', layer: 'RAMME', text, textHeight: 4,
        points });
    } else if (kind === 'inside text' || kind === 'standalone') {
      label = addText(doc, kind === 'standalone' ? 25 : 50, kind === 'standalone' ? 221 : 243, text, 'RAMME', 4);
    } else if (kind === 'standalone center' || kind === 'standalone repeated center') {
      label = addText(doc, 52, 248, text, 'TEXT', 4);
    } else if (kind === 'inside part number' || kind === 'inside position number') {
      const decorated = kind === 'inside part number' ? 'Part No. 7' : 'Pos. nr. 7';
      label = addText(doc, 25, 225, `${decorated} Plade S235 5mm 2 stk`, 'TEXT', 4);
    } else if (kind === 'text left') {
      label = addText(doc, -45, 240, text, 'RAMME', 4);
    } else {
      label = addText(doc, 25, 209, kind === 'part number' ? 'Part No. 7 Plade S235 5mm 2 stk' : text, 'RAMME', 4);
    }
    const labels = kind === 'duplicate' ? [label, addText(doc, 26, 262, text, 'RAMME', 4)] :
      kind === 'standalone repeated center' ? [label, addText(doc, 52, 254, text, 'TEXT', 4)] : [label];
    const profile = createDefaultSplitProfile();
    for (const entityIds of [undefined, [plate, hole, line], [plate, hole, line, ...labels]]) {
      const analysis = analyzeSplitParts(doc, profile, { entityIds });
      const batch = buildSplitPartsExportBatch(doc, analysis, profile);
      expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['7_Plade_S235_5mm_2x.dxf']);
      const exported = parseDxf(new TextDecoder().decode(batch.artifacts[0].serialized.bytes));
      expect(exported.entities.map(({ type }) => type).sort()).toEqual(square ?
        ['line', 'polyline', 'polyline'] : ['circle', 'line', 'polyline']);
      expect(batch.bomCsv?.content).toContain(';S235;5mm;2;100;60;');
      expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), Boolean(entityIds))
        .map(({ id }) => id)).toEqual(labels);
    }
  });

  it.each([
    { outerLayer: 'RAMME', marginLayer: 'RAMME', washer: false },
    { outerLayer: '0', marginLayer: 'RAMME', washer: false },
    { outerLayer: 'RAMME', marginLayer: 'RAMME', washer: true },
    { outerLayer: 'A3', marginLayer: 'RAMME', washer: false },
    { outerLayer: 'BORDER', marginLayer: 'BORDER', washer: false },
  ])('keeps both sheet margins out of the round blank export ($outerLayer/$marginLayer, washer=$washer)', ({ outerLayer, marginLayer, washer }) => {
    const doc = createBlankDocument('Double sheet border', 'mm');
    if (outerLayer === 'A3') doc.layers.push({ ...doc.layers[0], name: 'A3', visible: false });
    addRect(doc, 0, 0, 297, 210, outerLayer);
    addRect(doc, 5, 5, 287, 200, marginLayer);
    addCircle(doc, 39, 100, 25);
    if (washer) addCircle(doc, 39, 100, 8);
    const label = addText(doc, 9, 65, 'Pos 1 Skive S235 5mm 4 stk', 'TEXT', 4);
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['1_Skive_S235_5mm_4x.dxf']);
    const exported = parseDxf(new TextDecoder().decode(batch.artifacts[0].serialized.bytes));
    expect(exported.entities.map(({ type }) => type)).toEqual(washer ? ['circle', 'circle'] : ['circle']);
    expect(batch.bomCsv?.content).toContain(';S235;5mm;4;50;50;');
    expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), false)
      .map(({ id }) => id)).toEqual([label]);
  });

  it('uses the leader tip to name a round blank without retaining the sheet', () => {
    const doc = createBlankDocument('Round blank with a leader', 'mm');
    addRect(doc, 0, 0, 420, 297, 'RAMME');
    addCircle(doc, 50, 150, 40);
    const label = createId();
    doc.entities.push({ ...makeBaseProps(doc), id: label, type: 'leader', layer: 'TEXT', textHeight: 4,
      text: 'Pos 1 Skive S235 5mm 2 stk', points: [{ x: 9.5, y: 150 }, { x: 30, y: 168 }, { x: 50, y: 168 }] });
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['1_Skive_S235_5mm_2x.dxf']);
    const exported = parseDxf(new TextDecoder().decode(batch.artifacts[0].serialized.bytes));
    expect(exported.entities.map(({ type }) => type)).toEqual(['circle']);
    expect(batch.bomCsv?.content).toContain(';S235;5mm;2;80;80;');
    expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), false)
      .map(({ id }) => id)).toEqual([label]);
  });

  it.each([
    [390, 277, 'text'], [400, 277, 'leader'], [287, 200, 'text'], [380, 230, 'second blank'],
    [431.8, 279.4, 'left caption'], [1680, 1188, 'distant caption'],
    [2100, 1485, 'text'], [4200, 2970, 'leader'],
    [430, 307, 'range note'], [400, 277, 'edge row'], [400, 277, 'title fields'],
  ] as const)('splits a %s × %s frame with a %s', (width, height, kind) => {
    const doc = createBlankDocument('Nonstandard frames', 'mm');
    addRect(doc, 20, 10, width, height, 'RAMME');
    const profile = createDefaultSplitProfile();
    const labels: string[] = [];
    if (kind === 'range note') {
      addRect(doc, 40, 120, 60, 40);
      addRect(doc, 160, 120, 60, 40);
      addText(doc, 40, height - 2, 'Pos 1-2 laserskaeres', 'TEXT', 4);
    } else {
      addCircle(doc, 150, 150, 40);
      const position = 'Pos 1 Skive S235 5mm 2 stk';
      if (kind === 'leader') {
        const id = createId();
        doc.entities.push({ ...makeBaseProps(doc), id, type: 'leader', layer: 'TEXT', textHeight: 4, text: position,
          points: [{ x: 190.5, y: 150 }, { x: 205, y: 165 }, { x: 250, y: 165 }] });
        labels.push(id);
      } else if (kind === 'title fields') {
        addText(doc, 300, 18, 'CUSTOMER: ACME', 'TEXT', 4);
        addText(doc, 300, 14, 'Part No. AB-4711', 'TEXT', 4);
      } else if (kind === 'edge row') {
        addText(doc, 40, 14, position, 'TEXT', 4);
      } else {
        if (kind === 'left caption') labels.push(addText(doc, 56, 150, position, 'TEXT', 4));
        else labels.push(addText(doc, 120, kind === 'distant caption' ? 86 : 95, position, 'TEXT', 4));
        if (kind === 'second blank') addCircle(doc, 260, 145, 30);
      }
    }
    const analysis = analyzeSplitParts(doc, profile);
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    const names = labels.length ? ['1_Skive_S235_5mm_2x.dxf'] : ['Part_01_1x.dxf'];
    if (kind === 'range note' || kind === 'second blank') names.push('Part_02_1x.dxf');
    expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(names);
    for (const { serialized } of batch.artifacts) {
      const exported = parseDxf(new TextDecoder().decode(serialized.bytes));
      expect(exported.entities.map(({ type }) => type)).toEqual(kind === 'range note' ? ['polyline'] : ['circle']);
    }
    expect(batch.bomCsv?.content).toContain(kind === 'range note' ? ';60;40;' : ';80;80;');
    expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), false)
      .map(({ id }) => id)).toEqual(labels);
  });

  it.each([[420, 297, 0], [297, 210, 0], [100, 60, 0], [420, 297, -0.2], [297, 210, 2]])(
    'keeps a %s × %s plate before and after cleaning a leader with %s mm offset', (width, height, offset) => {
    const doc = createBlankDocument('Plate with a contour leader', 'mm');
    addRect(doc, 0, 0, width, height, 'RAMME');
    addCircle(doc, 53, 26, 10, 'RAMME');
    doc.entities.push({ ...makeBaseProps(doc), id: createId(), type: 'line', layer: 'RAMME',
      p1: { x: 28, y: 34 }, p2: { x: 46, y: 52 } });
    const label = createId();
    doc.entities.push({ ...makeBaseProps(doc), id: label, type: 'leader', layer: 'RAMME', textHeight: 4,
      text: 'Pos 7 Plade S235 5mm 2 stk', points: [{ x: offset, y: 30 }, { x: -18, y: 30 }, { x: -66, y: 30 }] });
    const profile = createDefaultSplitProfile();
    const clean = applySplitTextCleanupToDocument(doc, analyzeSplitParts(doc, profile), profile).doc;
    const geometryIds = doc.entities.filter(({ id }) => id !== label).map(({ id }) => id);
    const selected = analyzeSplitParts(doc, profile, { entityIds: geometryIds });
    const cleanedSelection = applySplitTextCleanupToDocument(doc, selected, profile).doc;
    const conflicting = { ...doc, customProperties: { Material: 'Existing drawing material' } };
    const cleanedConflict = applySplitTextCleanupToDocument(conflicting, analyzeSplitParts(conflicting, profile), profile).doc;
    const freeOnly = { ...profile, writeStructuredProperties: false };
    const cleanedFreeOnly = applySplitTextCleanupToDocument(doc, analyzeSplitParts(doc, freeOnly), freeOnly).doc;
    expect(clean.entities.some(({ id }) => id === label)).toBe(false);
    expect(cleanedSelection.entities.some(({ id }) => id === label)).toBe(false);
    expect(cleanedConflict.customProperties?.Material).toBe('Existing drawing material');
    const reopenedSelection = parseDxf(writeDxf(cleanedSelection), 'Reopened sheet');
    const translatedSelection = {
      ...cleanedSelection,
      entities: cleanedSelection.entities.map((entity) => translateEntity(entity, 50, 50)),
    };
    const reopenedTranslation = parseDxf(writeDxf(translatedSelection), 'Reopened translated plate');
    const firstExport = buildSplitPartsExportBatch(doc, analyzeSplitParts(doc, profile), profile).artifacts[0].serialized;
    const reopenedExport = parseDxf(new TextDecoder().decode(firstExport.bytes), firstExport.fileName);
    const firstFreeExport = buildSplitPartsExportBatch(doc, analyzeSplitParts(doc, freeOnly), freeOnly).artifacts[0].serialized;
    const reopenedFreeExport = parseDxf(new TextDecoder().decode(firstFreeExport.bytes), firstFreeExport.fileName);
    for (const source of [
      doc, clean, cleanedSelection, cleanedConflict, cleanedFreeOnly, reopenedSelection,
      reopenedTranslation, reopenedExport, reopenedFreeExport,
    ]) {
      for (const entityIds of [undefined, source.entities.map(({ id }) => id)]) {
        const batch = buildSplitPartsExportBatch(source, analyzeSplitParts(source, profile, { entityIds }), profile);
        expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['7_Plade_S235_5mm_2x.dxf']);
        const exported = parseDxf(new TextDecoder().decode(batch.artifacts[0].serialized.bytes));
        expect(exported.entities.map(({ type }) => type).sort()).toEqual(['circle', 'line', 'polyline']);
        expect(exported.customProperties?.PartInfo).toContain('Pos 7 Plade S235 5mm 2 stk');
        expect(batch.bomCsv?.content).toContain(`;S235;5mm;2;${width};${height};`);
      }
    }
  });

  it.each(['label at hole', 'tight rectangular plate', 'large round blank'])('distinguishes same-layer independent geometry (%s)', (kind) => {
    const doc = createBlankDocument('Same-layer contour controls', 'mm');
    let expectedSize: string;
    if (kind === 'label at hole') {
      addRect(doc, 0, 0, 200, 120, 'RAMME');
      addCircle(doc, 80, 60, 15, 'RAMME');
      addText(doc, 100, 60, 'Pos 1 Plade S235 5mm 2 stk', 'TEXT', 4);
      expectedSize = ';200;120;';
    } else if (kind === 'tight rectangular plate') {
      addRect(doc, 0, 0, 420, 297, 'RAMME');
      addRect(doc, 30, 25, 360, 250, 'RAMME');
      addCircle(doc, 80, 70, 8, 'RAMME');
      addText(doc, 180, 130, 'Pos 1 Plade S235 5mm 2 stk', 'TEXT', 4);
      expectedSize = ';360;250;';
    } else {
      addRect(doc, 0, 0, 390, 277, 'RAMME');
      addCircle(doc, 155, 140, 60, 'RAMME');
      addText(doc, 140, 50, 'Pos 1 Flange S235 5mm 2 stk', 'TEXT', 4);
      expectedSize = ';120;120;';
    }
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    expect(batch.artifacts).toHaveLength(1);
    const exported = parseDxf(new TextDecoder().decode(batch.artifacts[0].serialized.bytes));
    expect(exported.entities.map(({ type }) => type).sort())
      .toEqual(kind === 'large round blank' ? ['circle'] : ['circle', 'polyline']);
    expect(batch.bomCsv?.content).toContain(expectedSize);
  });

  it.each([[420, 297], [390, 277]])('leaves a leader and its %s × %s sheet outline out of both cuts', (width, height) => {
    const doc = createBlankDocument('Sheet with a leader on its border', 'mm');
    addRect(doc, 0, 0, width, height, 'RAMME');
    addRect(doc, 40, 150, 100, 60);
    addCircle(doc, 250, 160, 30);
    const label = addText(doc, 45, 140, 'Pos 1 Plade S235 5mm 2 stk', 'TEXT', 4);
    const leader = createId();
    doc.entities.push({ ...makeBaseProps(doc), id: leader, type: 'leader', layer: 'TEXT', textHeight: 4,
      text: 'Pos 2 Skive S235 5mm 4 stk', points: [{ x: 0, y: 100 }, { x: 20, y: 110 }, { x: 60, y: 110 }] });
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    expect(batch.artifacts.map(({ serialized }) => serialized.fileName))
      .toEqual(['1_Plade_S235_5mm_2x.dxf', 'Part_02_1x.dxf']);
    expect(batch.artifacts.map(({ serialized }) =>
      parseDxf(new TextDecoder().decode(serialized.bytes)).entities.map(({ type }) => type)))
      .toEqual([['polyline'], ['circle']]);
    expect(batch.bomCsv?.content).toContain(';S235;5mm;2;100;60;');
    expect(batch.bomCsv?.content).not.toContain('Pos 2');
    expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), false)
      .map(({ id }) => id)).toEqual([label]);
    expect(applySplitTextCleanupToDocument(doc, analysis, profile).doc.entities.some(({ id }) => id === leader)).toBe(true);
  });

  it.each([[420, 297], [390, 277]])('keeps an edge leader on a %s × %s sheet away from two unlabelled blanks', (width, height) => {
    const doc = createBlankDocument('Sheet with unlabelled blanks', 'mm');
    addRect(doc, 0, 0, width, height, 'RAMME');
    const blankIds = [addCircle(doc, 42, 100, 12, 'CUT'), addCircle(doc, 250, 160, 20, 'CUT')];
    const label = createId();
    doc.entities.push({ ...makeBaseProps(doc), id: label, type: 'leader', layer: 'TEXT', textHeight: 4,
      text: 'Pos 2 Skive S355 8mm 4 stk', points: [{ x: 0, y: 100 }, { x: 20, y: 110 }, { x: 60, y: 110 }] });
    for (const scope of ['whole', 'selected', 'filtered']) {
      const profile = createDefaultSplitProfile();
      if (scope === 'filtered') profile.excludedLayers.push('RAMME');
      const entityIds = scope === 'selected' ? blankIds : undefined;
      const analysis = analyzeSplitParts(doc, profile, { entityIds });
      const batch = buildSplitPartsExportBatch(doc, analysis, profile);
      expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['Part_01_1x.dxf', 'Part_02_1x.dxf']);
      for (const { serialized } of batch.artifacts) {
        expect(parseDxf(new TextDecoder().decode(serialized.bytes)).entities.map(({ type }) => type)).toEqual(['circle']);
      }
      expect(batch.bomCsv?.content).toContain(';24;24;');
      expect(batch.bomCsv?.content).toContain(';40;40;');
      expect(batch.bomCsv?.content).not.toContain('S355');
      expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), Boolean(entityIds))).toEqual([]);
      expect(applySplitTextCleanupToDocument(doc, analysis, profile).doc.entities.some(({ id }) => id === label)).toBe(true);
    }
  });

  it.each([
    ['RAMME', ['Part No. 4711', 'Material: S235', 'Thickness: 5 mm', 'Designed by: Test']],
    ['RAMME', ['Pos. nr. 12', 'Materiale: S355', 'Tykkelse: 8 mm', 'Tegnet af: Test']],
    ['0', ['Part No. 4711', 'Material S235 5mm', 'Weight 2.3 kg']],
    ['0', ['Part No. 4711', 'Material: S235', 'Thickness: 5 mm', 'Qty: 4', 'Finish: powder coat']],
  ] as const)('protects a title with manufacturing fields on %s', (layer, fields) => {
    const doc = createBlankDocument('Title with production metadata', 'mm');
    addRect(doc, 0, 0, 420, 297, 'RAMME');
    addRect(doc, 300, 5, 115, 60, layer);
    addRect(doc, 40, 150, 100, 60);
    const sheetIds = fields.map((value, index) => addText(doc, 305, 55 - 7 * index, value, 'TEXT', 3));
    const label = addText(doc, 45, 140, 'Pos 1 Plade S235 5mm 2 stk', 'TEXT', 4);
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['1_Plade_S235_5mm_2x.dxf']);
    const exported = parseDxf(new TextDecoder().decode(batch.artifacts[0].serialized.bytes));
    expect(exported.entities.map(({ type }) => type)).toEqual(['polyline']);
    expect(batch.bomCsv?.content).not.toMatch(/4711|Tegnet af|Designed by|Weight|;115;60;/);
    expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), false)
      .map(({ id }) => id)).toEqual([label]);
    expect(applySplitTextCleanupToDocument(doc, analysis, profile).doc.entities.map(({ id }) => id))
      .toEqual(expect.arrayContaining(sheetIds));
  });

  it('keeps the outline of a labelled plate inside a similarly sized outer frame', () => {
    const doc = createBlankDocument('Large plate on a framed sheet', 'mm');
    addRect(doc, -15, -12, 450, 321, 'RAMME');
    addRect(doc, 0, 0, 420, 297, 'RAMME');
    addCircle(doc, 53, 26, 10, 'RAMME');
    doc.entities.push({ ...makeBaseProps(doc), id: createId(), type: 'line', layer: 'RAMME',
      p1: { x: 28, y: 34 }, p2: { x: 46, y: 52 } });
    doc.entities.push({ ...makeBaseProps(doc), id: createId(), type: 'leader', layer: 'TEXT', textHeight: 4,
      text: 'Pos 7 Plade S235 5mm 2 stk', points: [{ x: 0, y: 30 }, { x: -18, y: 30 }, { x: -66, y: 30 }] });
    const profile = createDefaultSplitProfile();
    const after = applySplitTextCleanupToDocument(doc, analyzeSplitParts(doc, profile), profile).doc;
    for (const source of [doc, after, parseDxf(writeDxf(after), 'Reopened framed plate')]) {
      const batch = buildSplitPartsExportBatch(source, analyzeSplitParts(source, profile), profile);
      expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['7_Plade_S235_5mm_2x.dxf']);
      const exported = parseDxf(new TextDecoder().decode(batch.artifacts[0].serialized.bytes));
      expect(exported.entities.map(({ type }) => type).sort()).toEqual(['circle', 'line', 'polyline']);
      expect(batch.bomCsv?.content).toContain(';S235;5mm;2;420;297;');
    }
  });

  it.each([[390, 277], [400, 277], [630, 445.5]])('keeps a small round blank on the same layer as its %s × %s frame', (width, height) => {
    const doc = createBlankDocument('Small blank on a custom sheet', 'mm');
    addRect(doc, 0, 0, width, height, 'RAMME');
    addCircle(doc, 130, 145, 12, 'RAMME');
    const label = addText(doc, 120, 126, 'Pos 1 Skive S235 5mm 2 stk', 'TEXT', 4);
    const note = addText(doc, 12, height - 8, 'Pos 1 laserskæres', 'TEXT', 4);
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['1_Skive_S235_5mm_2x.dxf']);
    const exported = parseDxf(new TextDecoder().decode(batch.artifacts[0].serialized.bytes));
    expect(exported.entities.map(({ type }) => type)).toEqual(['circle']);
    expect(batch.bomCsv?.content).toContain(';S235;5mm;2;24;24;');
    expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), false)
      .map(({ id }) => id)).toEqual([label]);
    expect(applySplitTextCleanupToDocument(doc, analysis, profile).doc.entities.some(({ id }) => id === note)).toBe(true);
  });

  it.each(['Part No. 7', 'Pos. nr. 7'])('recognizes production details on separate lines after %s', (number) => {
    for (const form of ['multiline', 'stacked', 'material only', 'bare stacked', 'bare split across edge']) {
      const doc = createBlankDocument('Multiline plate callout', 'mm');
      addRect(doc, 0, 0, 420, 297, 'RAMME');
      addRect(doc, 300, 5, 100, 60, 'RAMME');
      addRect(doc, 368, 28, 10, 10, 'RAMME');
      doc.entities.push({ ...makeBaseProps(doc), id: createId(), type: 'line', layer: 'RAMME',
        p1: { x: 308, y: 40 }, p2: { x: 326, y: 58 } });
      if (form === 'multiline') {
        doc.entities.push({ ...makeBaseProps(doc), id: createId(), type: 'mtext', layer: 'TEXT',
          text: `${number} Plade\\PS235 5mm\\P2 stk`, position: { x: 320, y: 52 }, height: 4, width: 90, lineSpacing: 1.35, rotation: 0 });
      } else if (form === 'stacked' || form === 'bare stacked') {
        addText(doc, 320, 52, form === 'stacked' ? `${number} Plade` : number, 'TEXT', 4);
        addText(doc, 320, 45, 'S235 5mm', 'TEXT', 4);
        addText(doc, 320, 38, '2 stk', 'TEXT', 4);
      } else if (form === 'bare split across edge') {
        addText(doc, 320, 52, number, 'TEXT', 4);
        addText(doc, 320, 68, 'S235 5mm 2 stk', 'TEXT', 4);
      } else {
        addText(doc, 320, 52, `${number} Plade S235`, 'TEXT', 4);
      }
      const profile = createDefaultSplitProfile();
      const analysis = analyzeSplitParts(doc, profile);
      const batch = buildSplitPartsExportBatch(doc, analysis, profile);
      const partial = form === 'material only';
      expect(batch.artifacts.map(({ serialized }) => serialized.fileName))
        .toEqual([partial ? '7_Plade_S235_1x.dxf' : form.startsWith('bare') ? '7_S235_5mm_2x.dxf' : '7_Plade_S235_5mm_2x.dxf']);
      const exported = parseDxf(new TextDecoder().decode(batch.artifacts[0].serialized.bytes));
      expect(exported.entities.map(({ type }) => type).sort()).toEqual(['line', 'polyline', 'polyline']);
      expect(batch.bomCsv?.content).toContain(partial ? ';S235;;1;100;60;' : ';S235;5mm;2;100;60;');
      expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), false))
        .toHaveLength(form.endsWith('stacked') ? 3 : form === 'bare split across edge' ? 2 : 1);
    }
  });

  it.each(['title field', 'edge list', 'unlabelled pair', 'labelled single'])('keeps the A3 frame out of the cut with a loose %s', (kind) => {
    const doc = createBlankDocument('A3 sheet with text near the edge', 'mm');
    addRect(doc, 0, 0, 420, 297, 'RAMME');
    const intended: string[] = [];
    if (kind === 'title field' || kind === 'edge list') {
      addCircle(doc, 150, 150, 40);
      if (kind === 'title field') {
        addText(doc, 300, 18, 'CUSTOMER: ACME', 'TEXT', 3.5);
        addText(doc, 300, 8, 'Part No. AB-4711', 'TEXT', 3.5);
      } else addText(doc, 20, 10, 'Pos 1 Skive S235 5mm 4 stk', 'TEXT', 3.5);
    } else {
      addRect(doc, 40, 120, 60, 40);
      addRect(doc, 160, 120, 60, 40);
      const hasLabel = kind === 'labelled single';
      if (hasLabel) intended.push(addText(doc, 45, 112, 'Pos 1 Lasche S235 3mm 2 stk', 'TEXT', 3.5));
      addText(doc, 20, 285, hasLabel ? 'Pos 1 laserskaeres' : 'Pos 1-2 laserskaeres', 'TEXT', 3.5);
    }
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    const filenames = {
      'title field': ['Part_01_1x.dxf'], 'edge list': ['Part_01_1x.dxf'],
      'unlabelled pair': ['Part_01_1x.dxf', 'Part_02_1x.dxf'], 'labelled single': ['1_Lasche_S235_3mm_2x.dxf', 'Part_02_1x.dxf'],
    };
    expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(filenames[kind as keyof typeof filenames]);
    for (const { serialized } of batch.artifacts) {
      const exported = parseDxf(new TextDecoder().decode(serialized.bytes));
      expect(exported.entities.map(({ type }) => type)).toEqual(kind === 'title field' || kind === 'edge list' ? ['circle'] : ['polyline']);
    }
    expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), false)
      .map(({ id }) => id)).toEqual(intended);
  });

  it.each([
    [420, 297, 'title fields'], [400, 277, 'title fields'], [400, 277, 'title with material'],
    [420, 297, 'position row'], [420, 297, 'same position process'], [400, 277, 'same position process'],
    [420, 297, 'position range'], [420, 297, 'position range en dash'], [400, 277, 'position range spaces'],
  ] as const)(
    'protects nearby sheet text on a %s × %s sheet (%s)', (width, height, kind) => {
    const doc = createBlankDocument('Sheet text adjacent to blank', 'mm');
    addRect(doc, 0, 0, width, height, 'RAMME');
    const nearTop = kind === 'same position process' || kind.startsWith('position range');
    const blank = addRect(doc, kind.startsWith('title') ? 300 : 25, nearTop ? height - 58 : 19, 60, 40);
    const nearPlate = kind === 'same position process'
      ? addText(doc, 30, height - 67, 'Pos 1 Lasche S235 3mm 2 stk', 'TEXT', 4) : null;
    const sheetTexts: string[] = [];
    if (kind === 'title fields') {
      sheetTexts.push(addText(doc, 300, 14, 'CUSTOMER: ACME', 'TEXT', 4), addText(doc, 300, 8, 'Part No. AB-4711', 'TEXT', 4));
    } else if (kind === 'title with material') {
      const id = createId();
      doc.entities.push({ ...makeBaseProps(doc), id, type: 'mtext', layer: 'TEXT', text: 'Part No. AB-4711\\PMateriale: S235',
        position: { x: 300, y: 12 }, height: 4, width: 90, lineSpacing: 1.35, rotation: 0 });
      sheetTexts.push(id);
    } else {
      const note = nearPlate ? 'Pos 1 laserskæres' : kind === 'position range en dash' ? 'Pos 1–2 laserskæres' :
        kind === 'position range spaces' ? 'Pos 1 - 2 laserskæres i S235 5mm' :
          nearTop ? 'Pos 1-2 laserskaeres' : 'Pos 1 Skive S235 5mm 4 stk';
      sheetTexts.push(addText(doc, 20, nearTop ? height - 12 : 10, note, 'TEXT', 4));
    }
    for (const scope of ['full', 'selection', 'filter']) {
      const profile = createDefaultSplitProfile();
      if (scope === 'filter') profile.excludedLayers.push('RAMME');
      const entityIds = scope === 'selection' ? [blank] : undefined;
      const analysis = analyzeSplitParts(doc, profile, { entityIds });
      const batch = buildSplitPartsExportBatch(doc, analysis, profile);
      expect(batch.artifacts.map(({ serialized }) => serialized.fileName))
        .toEqual([nearPlate ? '1_Lasche_S235_3mm_2x.dxf' : 'Part_01_1x.dxf']);
      const exported = parseDxf(new TextDecoder().decode(batch.artifacts[0].serialized.bytes));
      expect(exported.entities.map(({ type }) => type)).toEqual(['polyline']);
      expect(batch.bomCsv?.content).toContain(';60;40;');
      expect(batch.bomCsv?.content).not.toMatch(/ACME|AB-4711|lasersk(?:æ|ae)res|Skive/);
      expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), Boolean(entityIds))
        .map(({ id }) => id)).toEqual(nearPlate ? [nearPlate] : []);
      expect(applySplitTextCleanupToDocument(doc, analysis, profile).doc.entities.map(({ id }) => id))
        .toEqual(expect.arrayContaining(sheetTexts));
    }
  });

  it.each([[80, 70], [95, 77]])('leaves position rows at y=%s and y=%s out of a nearby part and the cleanup', (upper, lower) => {
    const doc = createBlankDocument('Positions in an unboxed margin table', 'mm');
    addRect(doc, 0, 0, 420, 297, 'RAMME');
    addRect(doc, 344, 69, 60, 40);
    const local = addText(doc, 354, 60, 'Pos 1 Skive S235 5mm 2 stk', 'TEXT', 4);
    const rows = [addText(doc, 408, upper, 'Pos 1 Arkrække S355 8mm 4 stk', 'TEXT', 4),
      addText(doc, 408, lower, 'Pos 2 Arkrække S355 8mm 4 stk', 'TEXT', 4)];
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['1_Skive_S235_5mm_2x.dxf']);
    const exported = parseDxf(new TextDecoder().decode(batch.artifacts[0].serialized.bytes));
    expect(exported.entities.map(({ type }) => type)).toEqual(['polyline']);
    expect(batch.bomCsv?.content).toContain(';S235;5mm;2;60;40;');
    expect(batch.bomCsv?.content).not.toContain('Arkrække');
    expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), false)
      .map(({ id }) => id)).toEqual([local]);
    expect(applySplitTextCleanupToDocument(doc, analysis, profile).doc.entities.map(({ id }) => id))
      .toEqual(expect.arrayContaining(rows));
  });

  it.each([
    { x: 98, y: 100, height: 60, labelX: 108, labelY: 125,
      rows: [[8, 130, 'Pos 1 Mounting plate'], [8, 122, 'Pos 2 Support bracket'], [8, 114, 'Pos 3 Gusset stiffener']] },
    { x: 60, y: 120, height: 60, labelX: 70, labelY: 145,
      rows: [[8, 55, 'Pos 1 Sheet row'], [8, 37, 'Pos 2 Sheet row']] },
    { x: 45, y: 50, height: 180, labelX: 10, labelY: 140,
      rows: [[10, 10, 'Pos 9 Sheet row']] },
    { x: 45, y: 50, height: 180, labelX: 10, labelY: 140,
      rows: [[10, 20, 'Pos 9 Sheet row']] },
    { x: 40, y: 8, height: 60, labelX: 8, labelY: 20, rows: [] },
    { x: 40, y: 229, height: 60, labelX: 8, labelY: 277, rows: [] },
    { x: 20, y: 40, height: 60, labelX: 6, labelY: 22, rows: [] },
    { x: 260, y: 5, height: 60, labelX: 375, labelY: 10, rows: [] },
    { x: 60, y: 120, height: 30, labelX: 65, labelY: 132,
      rows: [[8, 82, 'Pos 1 Sheet row'], [8, 64, 'Pos 2 Sheet row']] },
  ] as const)('protects margin rows without moving the label at ($labelX, $labelY)', ({
    x, y, height, labelX, labelY, rows,
  }) => {
    const doc = createBlankDocument('Margin rows and local label', 'mm');
    addRect(doc, 0, 0, 420, 297, 'RAMME');
    const width = height === 180 ? 180 : height === 30 ? 45 : x === 20 ? 60 : 100;
    const part = addRect(doc, x, y, width, height);
    const label = 'Pos 1 Lasche S235 5mm 2 stk';
    const local = addText(doc, labelX, labelY, label, 'TEXT', 4);
    for (const [rowX, rowY, note] of rows) addText(doc, rowX, rowY, note, 'TEXT', 4);
    for (const scope of ['whole', 'selected', 'filtered']) {
      const profile = createDefaultSplitProfile();
      if (scope === 'filtered') profile.excludedLayers.push('RAMME');
      const entityIds = scope === 'selected' ? [part] : undefined;
      const analysis = analyzeSplitParts(doc, profile, { entityIds });
      const batch = buildSplitPartsExportBatch(doc, analysis, profile);
      expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['1_Lasche_S235_5mm_2x.dxf']);
      const exported = parseDxf(new TextDecoder().decode(batch.artifacts[0].serialized.bytes));
      expect(exported.entities.map(({ type }) => type)).toEqual(['polyline']);
      expect(batch.bomCsv?.content).toContain(`;S235;5mm;2;${width};${height};`);
      expect(batch.bomCsv?.content).toContain(label);
      for (const [, , note] of rows) expect(batch.bomCsv?.content).not.toContain(note);
      expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), Boolean(entityIds))
        .map(({ id }) => id)).toEqual([local]);
      const cleaned = parseDxf(writeDxf(applySplitTextCleanupToDocument(doc, analysis, profile).doc));
      expect(cleaned.entities.flatMap((entity) => entity.type === 'text' ? [entity.text] : [])).toEqual(rows.map((row) => row[2]));
    }
  });

  it.each(['left', 'right'])('keeps the selected part’s label among aligned %s-margin captions', (side) => {
    const doc = createBlankDocument('Aligned captions by separate parts', 'mm');
    addRect(doc, 0, 0, 420, 297, 'RAMME');
    const x = side === 'left' ? 45 : 255;
    const labelX = side === 'left' ? 10 : 350;
    const part = addRect(doc, x, 100, 80, 20, 'CUT');
    addRect(doc, x, 125, 80, 20, 'CUT');
    const local = addText(doc, labelX, 108, 'Pos 1 Beslag S235 5mm 2 stk', 'LABELS', 4);
    const neighbor = 'Pos 2 Vinkel S235 5mm 4 stk';
    addText(doc, labelX, 133, neighbor, 'LABELS', 4);
    const profile = createDefaultSplitProfile();
    for (const entityIds of [[part], [part, local]]) {
      const analysis = analyzeSplitParts(doc, profile, { entityIds });
      const batch = buildSplitPartsExportBatch(doc, analysis, profile);
      expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['1_Beslag_S235_5mm_2x.dxf']);
      expect(batch.bomCsv?.content).toContain(';S235;5mm;2;80;20;');
      expect(batch.bomCsv?.content).not.toContain('Vinkel');
      expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), true)
        .map(({ id }) => id)).toEqual([local]);
      const cleaned = parseDxf(writeDxf(applySplitTextCleanupToDocument(doc, analysis, profile).doc));
      expect(cleaned.entities.flatMap((entity) => entity.type === 'text' ? [entity.text] : [])).toEqual([neighbor]);
    }
  });

  it.each(['parts list', 'title block'])('keeps an excluded closed TITLE %s out of the part metadata', (kind) => {
    const doc = createBlankDocument('Excluded title layer', 'mm');
    addRect(doc, 0, 0, 420, 297, 'RAMME');
    addRect(doc, 175, 10, 100, 60, 'CUT');
    const label = addText(doc, 180, 35, 'Pos 1 Plade S235 5mm 2 stk', 'LABELS', 4);
    addRect(doc, 287, 0, 133, 60, 'TITLE');
    const notes = kind === 'parts list'
      ? ['Pos. Betegnelse Materiale Antal', 'Pos 2 Arkrække S355 8mm 4 stk', 'Pos 3 Arkrække S355 8mm 4 stk']
      : ['Drawing No: 4711', 'Material: S355', 'Pos 9 Arkrække S355 8mm 4 stk'];
    notes.forEach((value, index) => addText(doc, 294, 46 - 12 * index, value, 'LABELS', 4));
    const profile = createDefaultSplitProfile();
    profile.excludedLayers.push('TITLE');
    const analysis = analyzeSplitParts(doc, profile);
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['1_Plade_S235_5mm_2x.dxf']);
    expect(batch.bomCsv?.content).not.toMatch(/S355|4711|Betegnelse/);
    expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), false)
      .map(({ id }) => id)).toEqual([label]);
    const cleaned = parseDxf(writeDxf(applySplitTextCleanupToDocument(doc, analysis, profile).doc));
    expect(cleaned.entities.flatMap((entity) => entity.type === 'text' ? [entity.text] : [])).toEqual(notes);
  });

  it.each([
    'open', 'closed', 'long', 'bottom header', 'open columns', 'small endpoint offset', 'blank row', 'template end',
    'tall header', 'columns in title', 'cell lines', 'tall blank end', 'tall blank with cell lines',
    'merged header cells', 'merged polyline cells', 'merged body cells', 'flush offset',
    'merged body with isolated lines', 'merged body with isolated polylines',
    'merged body with a line extension', 'merged body with a polyline extension',
    'merged body with a cut close to a column',
    'merged header above a title block', 'merged columns above a title block', 'merged body with a touching triangle',
  ])('keeps a %s parts list out of the cuts', (kind) => {
    const doc = createBlankDocument('Standalone parts list', 'mm');
    addRect(doc, 0, 0, 420, 297, 'RAMME');
    const part = addRect(doc, 65, 70, 100, 60, 'CUT');
    const local = addText(doc, 70, 58, 'Pos 1 Plade S235 5mm 2 stk', 'LABELS', 4);
    if (kind === 'closed') addRect(doc, 287, 72, 124, 70, 'TITLE');
    const short = kind === 'open' || kind === 'closed' || kind === 'small endpoint offset' || kind === 'flush offset';
    const adjoiningTitle = kind === 'tall header' || kind === 'columns in title';
    const headerAboveTitle = kind === 'merged header above a title block';
    const mergedColumns = kind === 'merged columns above a title block';
    const titleStack = headerAboveTitle || mergedColumns;
    const mergedHeader = kind === 'merged header cells' || kind === 'merged polyline cells' || headerAboveTitle;
    const closeToColumn = kind === 'merged body with a cut close to a column';
    const isolatedContour = kind === 'merged body with isolated lines' || kind === 'merged body with isolated polylines' || closeToColumn;
    const extendedColumn = kind === 'merged body with a line extension' || kind === 'merged body with a polyline extension';
    const triangleCut = kind === 'merged body with a touching triangle';
    const mergedBody = kind === 'merged body cells' || isolatedContour || extendedColumn || triangleCut;
    const splitCells = kind === 'cell lines' || kind === 'tall blank with cell lines' || mergedHeader || mergedBody || mergedColumns;
    const tallBlank = kind === 'tall blank end' || kind === 'tall blank with cell lines';
    const yDividers = short ? [120, 101] : adjoiningTitle
      ? kind === 'tall header' ? [82, 90, 98, 106] : [68, 76, 84, 92]
      : Array.from({ length: 10 }, (_, index) => 190 - 10 * index);
    if (tallBlank) yDividers[yDividers.length - 1] = 90;
    const columnEdges = splitCells ? [287, 300, 350, 387, 411] : [287, kind === 'flush offset' ? 420 : 411];
    const addStroke = (p1: { x: number; y: number }, p2: { x: number; y: number },
      asPolyline = kind === 'merged polyline cells' || kind === 'merged body with isolated polylines') => {
      const base = { ...makeBaseProps(doc), layer: 'TITLE' };
      doc.entities.push(asPolyline
        ? { ...base, type: 'polyline', vertices: [p1, p2], closed: false }
        : { ...base, type: 'line', p1, p2 });
      return base.id;
    };
    for (const y of yDividers) {
      for (const [index, end] of columnEdges.slice(1).entries()) {
        if (closeToColumn ? index === 2 && (y === 150 || y === 160) :
          mergedBody && index === 1 && (y === 150 || y === 140)) continue;
        const start = kind === 'small endpoint offset' && y === 101 ? 287.0008 : columnEdges[index];
        const finish = kind === 'flush offset' && y === 101 ? end + 0.0008 : end;
        addStroke({ x: start, y }, { x: finish, y });
      }
    }
    if (splitCells) for (const x of columnEdges.slice(1, -1)) {
      for (const [index, y] of yDividers.slice(1).entries()) {
        if ((mergedHeader || closeToColumn) && index === 0) continue;
        if (extendedColumn && x === 350 && index === 0) continue;
        if (mergedColumns && x === 350 && y === 140) continue;
        addStroke({ x, y }, { x, y: yDividers[index] });
      }
    }
    if (kind === 'open columns' || kind === 'blank row' || kind === 'tall blank end') {
      for (const x of [300, 350, 387]) {
        doc.entities.push({ ...makeBaseProps(doc), type: 'line', layer: 'TITLE', p1: { x, y: tallBlank ? 90 : 93 }, p2: { x, y: 204 } });
      }
    }
    const rowCount = short ? 2 : kind === 'template end' || adjoiningTitle ? 3 : tallBlank ? 7 : 8;
    const tableTexts = ['Pos. Betegnelse Materiale Antal', ...Array.from({ length: rowCount },
      (_, index) => `Pos ${index + 1} Arkrække S355 8mm 4 stk`)];
    const tableLevels = short ? [128, 108, 90] : adjoiningTitle
      ? [62, ...tableTexts.slice(1).map((_, index) => yDividers[index] + 2)] : kind === 'bottom header'
      ? tableTexts.map((_, index) => 103 + 10 * index)
      : tableTexts.map((_, index) => 183 - 10 * index);
    if (kind === 'blank row') {
      tableTexts.splice(4, 1);
      tableLevels.splice(4, 1);
    }
    tableTexts.forEach((value, index) => addText(doc, 294, tableLevels[index], value, 'LABELS', 4));
    if (adjoiningTitle || titleStack) {
      addRect(doc, 287, 0, 124, titleStack ? 100 : 60, 'TITLE');
      tableTexts.push('Drawing No: 4711', 'Scale: 1:1');
      addText(doc, 292, 45, tableTexts[tableTexts.length - 2], 'LABELS', 4);
      addText(doc, 292, 33, tableTexts[tableTexts.length - 1], 'LABELS', 4);
    }
    if (titleStack) {
      for (const x of headerAboveTitle ? [300, 350, 387] : [350]) {
        addStroke({ x, y: headerAboveTitle ? 30 : 0 }, { x, y: 100 });
      }
    }
    if (kind === 'columns in title') {
      for (const x of [300, 350, 387]) {
        doc.entities.push({ ...makeBaseProps(doc), type: 'line', layer: 'TITLE', p1: { x, y: 30 }, p2: { x, y: 92 } });
      }
    }
    const separateCutIds: string[] = [];
    if (isolatedContour) {
      const { x, y } = closeToColumn ? { x: 350.01, y: 146 } : { x: 315, y: 143 };
      const points = [{ x, y }, { x: x + 20, y }, { x: x + 20, y: y + 14 }, { x, y: y + 14 }];
      points.forEach((point, index) => separateCutIds.push(addStroke(point, points[(index + 1) % points.length])));
    }
    if (extendedColumn) {
      separateCutIds.push(addStroke({ x: 350, y: 95 }, { x: 350, y: 100 }, kind === 'merged body with a polyline extension'));
    }
    if (triangleCut) {
      const base = { ...makeBaseProps(doc), layer: 'TITLE' };
      doc.entities.push({ ...base, type: 'polyline', closed: false,
        vertices: [{ x: 360, y: 140 }, { x: 380, y: 140 }, { x: 370, y: 148 }, { x: 360, y: 140 }] });
      separateCutIds.push(base.id);
    }
    for (const scope of ['whole', 'selected', 'filtered']) {
      const profile = createDefaultSplitProfile();
      if (scope === 'filtered') profile.excludedLayers.push('TITLE');
      const selectedCuts = extendedColumn || closeToColumn || titleStack || triangleCut
        ? doc.entities.filter(({ layer }) => layer === 'TITLE').map(({ id }) => id) : separateCutIds;
      const entityIds = scope === 'selected' ? [part, ...selectedCuts] : undefined;
      const analysis = analyzeSplitParts(doc, profile, { entityIds });
      if (scope === 'whole') {
        const lists = analysis.frames.filter(({ reasonCode }) => reasonCode === 'parts-list');
        expect(lists.map(({ ignored }) => ignored)).toEqual([true]);
        const included = analyzeSplitParts(doc, profile, { overrides: { frameIgnoreOverrides: { [lists[0].id]: false } } });
        expect(buildSplitPartsExportBatch(doc, included, profile).artifacts.length).toBeGreaterThan(1);
      }
      const batch = buildSplitPartsExportBatch(doc, analysis, profile);
      const expectSeparateCut = separateCutIds.length > 0 && scope !== 'filtered';
      expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual([
        '1_Plade_S235_5mm_2x.dxf', ...(expectSeparateCut ? ['Part_02_1x.dxf'] : []),
      ]);
      const exported = parseDxf(new TextDecoder().decode(batch.artifacts[0].serialized.bytes));
      expect(exported.entities.map(({ type }) => type)).toEqual(['polyline']);
      if (expectSeparateCut) {
        const cuts = parseDxf(new TextDecoder().decode(batch.artifacts[1].serialized.bytes));
        const strokeType = kind === 'merged body with isolated polylines' || kind === 'merged body with a polyline extension' || triangleCut
          ? 'polyline' : 'line';
        expect(cuts.entities.map(({ type }) => type)).toEqual(Array(separateCutIds.length).fill(strokeType));
        const dimensions = extendedColumn ? '0;5' : triangleCut ? '20;8' : '20;14';
        expect(batch.bomCsv?.content).toContain(`;Part_02;;;1;${dimensions};`);
      }
      expect(batch.bomCsv?.content).toContain(';S235;5mm;2;100;60;');
      expect(batch.bomCsv?.content).not.toMatch(/Arkrække|Betegnelse|S355/);
      expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), Boolean(entityIds))
        .map(({ id }) => id)).toEqual([local]);
      const cleaned = parseDxf(writeDxf(applySplitTextCleanupToDocument(doc, analysis, profile).doc));
      expect(cleaned.entities.flatMap((entity) => entity.type === 'text' ? [entity.text] : [])).toEqual(tableTexts);
      expect(cleaned.entities.length).toBe(doc.entities.length - 1);
    }
  });

  it('keeps the production caption directly above an open table header', () => {
    const doc = createBlankDocument('Part above parts list', 'mm');
    addRect(doc, 0, 0, 420, 297, 'RAMME');
    addRect(doc, 300, 150, 80, 50, 'CUT');
    const label = addText(doc, 300, 137, 'Pos 4 Knægt S235 5mm 3 stk', 'LABELS', 4);
    for (const y of [120, 101]) {
      doc.entities.push({ ...makeBaseProps(doc), type: 'line', layer: 'TITLE', p1: { x: 287, y }, p2: { x: 411, y } });
    }
    const tableTexts = ['Pos. Betegnelse Materiale Antal', 'Pos 2 Arkrække S355 8mm 4 stk', 'Pos 3 Arkrække S355 8mm 4 stk'];
    tableTexts.forEach((value, index) => addText(doc, 294, [128, 108, 90][index], value, 'LABELS', 4));
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['4_Knægt_S235_5mm_3x.dxf']);
    expect(batch.bomCsv?.content).toContain(';S235;5mm;3;80;50;');
    expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), false)
      .map(({ id }) => id)).toEqual([label]);
    const cleaned = parseDxf(writeDxf(applySplitTextCleanupToDocument(doc, analysis, profile).doc));
    expect(cleaned.entities.flatMap((entity) => entity.type === 'text' ? [entity.text] : [])).toEqual(tableTexts);
  });

  it.each(['Pos 1, 2 laserskæres', 'Pos 1, 2, 3 laserskæres', 'Pos 1, 2; bukkes', 'Pos 1, 2 og 3 afgrates'])(
    'keeps the production note "%s" on the sheet', (note) => {
    const doc = createBlankDocument('Position list on sheet', 'mm');
    addRect(doc, 0, 0, 420, 297, 'RAMME');
    addRect(doc, 25, 239, 60, 40);
    addRect(doc, 125, 239, 60, 40);
    const local = addText(doc, 30, 230, 'Pos 1 Lasche S235 3mm 2 stk', 'LABELS', 4);
    addText(doc, 20, 285, note, 'LABELS', 4);
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['1_Lasche_S235_3mm_2x.dxf', 'Part_02_1x.dxf']);
    expect(batch.bomCsv?.content).not.toContain(note);
    expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), false)
      .map(({ id }) => id)).toEqual([local]);
    const cleaned = parseDxf(writeDxf(applySplitTextCleanupToDocument(doc, analysis, profile).doc));
    expect(cleaned.entities.flatMap((entity) => entity.type === 'text' ? [entity.text] : [])).toEqual([note]);
  });

  it('retains the sheet context for a large part when a custom frame is out of scope', () => {
    const doc = createBlankDocument('Large part on custom sheet', 'mm');
    addRect(doc, 0, 0, 390, 277, 'RAMME');
    const part = addRect(doc, 95, 40, 200, 150);
    const label = addText(doc, 110, 30, 'Pos 1 Lasche S235 5mm 2 stk', 'TEXT', 4);
    const notes = [addText(doc, 25, 16, 'Pos 1 laserskæres', 'TEXT', 4), addText(doc, 20, 10, 'Pos 9 Sheet row', 'TEXT', 4)];
    for (const scope of ['whole', 'selected', 'filtered']) {
      const profile = createDefaultSplitProfile();
      if (scope === 'filtered') profile.excludedLayers.push('RAMME');
      const entityIds = scope === 'selected' ? [part] : undefined;
      const analysis = analyzeSplitParts(doc, profile, { entityIds });
      const batch = buildSplitPartsExportBatch(doc, analysis, profile);
      expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['1_Lasche_S235_5mm_2x.dxf']);
      const exported = parseDxf(new TextDecoder().decode(batch.artifacts[0].serialized.bytes));
      expect(exported.entities.map(({ type }) => type)).toEqual(['polyline']);
      expect(batch.bomCsv?.content).toContain(';S235;5mm;2;200;150;');
      expect(batch.bomCsv?.content).not.toMatch(/Sheet row|laserskæres/);
      expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), Boolean(entityIds))
        .map(({ id }) => id)).toEqual([label]);
      expect(applySplitTextCleanupToDocument(doc, analysis, profile).doc.entities.map(({ id }) => id))
        .toEqual(expect.arrayContaining(notes));
    }
  });

  it.each([[420, 297], [400, 277], [1680, 1188]])('does not export an empty %s × %s frame with a range note', (width, height) => {
    const doc = createBlankDocument('Empty sheet', 'mm');
    addRect(doc, 0, 0, width, height, 'RAMME');
    addText(doc, 20, height - 12, 'Pos 1-2 laserskaeres', 'TEXT', 4);
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);
    expect(resolveSplitPartsForExport(doc, analysis, profile)).toEqual([]);
    expect(applySplitTextCleanupToDocument(doc, analysis, profile).doc.entities).toEqual(doc.entities);
  });

  it.each(['NOTE: NO SHARP EDGES', 'Pos 1-2 laserskaeres', 'Tegn. nr. 4711'])(
    'keeps a RAMME sheet with small rectangular blanks out of the cut when marked %s', (note) => {
    const doc = createBlankDocument('Small blanks on a sheet', 'mm');
    addRect(doc, 0, 0, 420, 297, 'RAMME');
    addRect(doc, 40, 120, 60, 40);
    addRect(doc, 160, 120, 60, 40);
    const labels = [addText(doc, 45, 112, 'Pos 1 Lasche S235 3mm 2 stk', 'TEXT', 3.5),
      addText(doc, 165, 112, 'Pos 2 Lasche S235 3mm 4 stk', 'TEXT', 3.5)];
    addText(doc, 20, 270, note, 'TEXT', 3.5);
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    expect(batch.artifacts.map(({ serialized }) => serialized.fileName)).toEqual(['1_Lasche_S235_3mm_2x.dxf', '2_Lasche_S235_3mm_4x.dxf']);
    for (const { serialized } of batch.artifacts) {
      const exported = parseDxf(new TextDecoder().decode(serialized.bytes));
      expect(exported.entities.map(({ type }) => type)).toEqual(['polyline']);
    }
    expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, analysis, profile), false)
      .map(({ id }) => id)).toEqual(labels);
  });

  it('exports a labelled frame-layer part and its internal work line', () => {
    const doc = createBlankDocument('Mixed frame-layer cutting geometry', 'mm');
    addRect(doc, 0, 0, 420, 297, 'RAMME');
    addRect(doc, 115, 75, 110, 110, 'RAMME');
    addRect(doc, 289, 80, 80, 50);
    doc.entities.push({ ...makeBaseProps(doc), id: createId(), type: 'line', layer: 'RAMME', p1: { x: 140, y: 115 }, p2: { x: 190, y: 145 } });
    addText(doc, 140, 105, 'Pos 7 S235 5mm', 'RAMME', 4);
    addText(doc, 292, 70, 'Pos 8 Lasche 4mm');
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    expect(batch.artifacts).toHaveLength(2);
    const realPlate = batch.artifacts.find(({ serialized }) => serialized.fileName === '7_S235_5mm_1x.dxf');
    expect(realPlate).toBeDefined();
    const exported = parseDxf(new TextDecoder().decode(realPlate?.serialized.bytes));
    expect(exported.entities.map(({ type }) => type).sort()).toEqual(['line', 'polyline']);
  });

  it('keeps a zero-gap blank inside an open concave slot separate from its surrounding part', () => {
    const doc = createBlankDocument('U plate and nested blank', 'mm');
    const uPlate = createId();
    doc.entities.push({
      ...makeBaseProps(doc), id: uPlate, type: 'polyline', layer: '0', closed: true,
      vertices: [
        { x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 80, y: 100 },
        { x: 80, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 100 }, { x: 0, y: 100 },
      ],
    });
    const blank = addRect(doc, 20, 20, 60, 60);
    const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
    expect(analysis.parts.map(({ entityIds }) => entityIds)).toEqual([[uPlate], [blank]]);
  });

  it('preserves local leaders snapped to a contour edge or hole', () => {
    const doc = createBlankDocument('Edge and hole leaders', 'mm');
    addRect(doc, 0, 0, 120, 80);
    addCircle(doc, 40, 40, 10);
    const label = addText(doc, 5, -10, 'Pos 1 S355 5mm');
    const addLeader = (x: number, text: string) => {
      const id = createId();
      doc.entities.push({ ...makeBaseProps(doc), id, type: 'leader', layer: 'TEXT', points: [{ x, y: 40 }, { x: 143, y: 55 }], text, textHeight: 4 });
      return id;
    };
    const edge = addLeader(120, 'NOTE: DEBURR THIS EDGE');
    const hole = addLeader(50, 'NOTE: TAP THIS HOLE');
    const outside = addLeader(121, 'NOTE: VERIFY SHEET');
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);
    const parts = resolveSplitPartsForExport(doc, analysis, profile);
    expect(parts[0].freeFieldValue).toContain('DEBURR THIS EDGE');
    expect(parts[0].freeFieldValue).toContain('TAP THIS HOLE');
    expect(analysis.unassignedTextIds).toContain(outside);
    expect(previewSplitCleanupTexts(doc, parts, false).map(({ id }) => id)).toEqual([label, edge, hole]);
  });

  it('leaves a loose material heading out of unlabeled parts and a closer material label', () => {
    const doc = createBlankDocument('Detached material heading', 'mm');
    addRect(doc, 0, 0, 120, 80);
    addRect(doc, 150, 0, 100, 60);
    const heading = addText(doc, 5, 120, 'MATERIALE: S235 8mm', 'TEXT', 4);
    const profile = createDefaultSplitProfile();
    const unlabeled = analyzeSplitParts(doc, profile);
    expect(unlabeled.unassignedTextIds).toContain(heading);
    expect(unlabeled.parts.map(({ parsed }) => parsed.material)).toEqual(['', '']);

    const ownLabel = addText(doc, 5, -5, 'Bracket S355 5mm', 'TEXT', 4);
    const labeled = analyzeSplitParts(doc, profile);
    expect(labeled.parts[0].parsed).toMatchObject({ partName: 'Bracket', material: 'S355', thickness: '5mm' });
    expect(labeled.unassignedTextIds).toContain(heading);
    expect(previewSplitCleanupTexts(doc, resolveSplitPartsForExport(doc, labeled, profile), false)
      .map(({ id }) => id)).toEqual([ownLabel]);
  });

  it('keeps individual material-only callouts and stacked edge notes with their respective parts', () => {
    const doc = createBlankDocument('Local material callouts', 'mm');
    addRect(doc, 0, 0, 120, 80);
    addRect(doc, 220, 0, 80, 60);
    addText(doc, 5, -21, 'Materiale: S235 5mm', 'TEXT', 4);
    addText(doc, 225, -21, 'Materiale: AISI 304 3mm', 'TEXT', 4);
    const edgeNote = addText(doc, 225, -28, 'Alle kanter afrundes R2', 'TEXT', 4);
    const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
    expect(analysis.parts.map((part) => part.parsed.material)).toEqual(['S235', 'AISI 304']);
    expect(analysis.parts[1].textIds).toContain(edgeNote);
  });

  it.each([
    ['Pos 101 - Bundplade - S355 8mm', '101 Bundplade', ''],
    ['Pos 101 S355 8mm Bukkes', '101', 'Bukkes'],
    ['Pos 7 Afgrates', '7', 'Afgrates'],
    ['Pos 4 Laser cut 2 stk', '4', 'Laser cut'],
    ['Pos 101 BORES M8', '101', 'BORES M8'],
    ['Pos 6 – Konsol – S235', '6 Konsol', ''],
    ['Pos.101 Bundplade S355 8mm 4 stk Bukkes', '101 Bundplade', 'Bukkes'],
  ])('handles the name and process text in %s', (label, partName, remainder) => {
    const doc = createBlankDocument('One part', 'mm');
    addRect(doc, 0, 0, 120, 80);
    addText(doc, 5, -18, label);
    expect(analyzeSplitParts(doc, createDefaultSplitProfile()).parts[0].parsed).toMatchObject({ partName, remainder });
  });

  it('exports the full decimal-comma thickness without absorbing its first digit into the name', () => {
    const doc = createBlankDocument('Decimal thickness', 'mm');
    addRect(doc, 0, 0, 120, 80);
    addText(doc, 5, -18, 'Pos 101 Bundplade 2,5mm 4 stk');
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);
    expect(analysis.parts[0].parsed).toMatchObject({ partName: '101 Bundplade', thickness: '2.5mm', quantity: 4 });
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    expect(batch.artifacts[0].serialized.fileName).toBe('101_Bundplade_2.5mm_4x.dxf');
    expect(batch.bomCsv?.content).toContain(';2.5mm;4;');
  });
  it.each([
    ['Mat: S355,Pos 101', { material: 'S355' }],
    ['S355 8mm Pos 101', { material: 'S355', thickness: '8mm' }],
    ['4 stk Pos 101', { quantity: 4, quantityMatched: true }],
  ])('retains metadata in %s before the position identifier', (label, metadata) => {
    const doc = createBlankDocument('One part', 'mm');
    addRect(doc, 0, 0, 120, 80);
    addText(doc, 5, -18, label);
    const part = analyzeSplitParts(doc, createDefaultSplitProfile()).parts[0];
    expect(part.parsed).toMatchObject({ partName: '101', ...metadata });
  });

  it('splits a multi-part customer sheet with holes, chained lines, and DK/EN/DE material+qty text', () => {
    const doc = createBlankDocument('CustomerSheet_01', 'mm');

    // Part 1: 120x80 plate with 2 bolt holes + Danish callout below
    addRect(doc, 0, 0, 120, 80);
    addCircle(doc, 25, 40, 8);
    addCircle(doc, 95, 40, 8);
    addText(doc, 5, -20, 'Pos 101 - S235JR 5mm - 4 stk');

    // Part 2: Circular flange with center bore + stainless callout below
    addCircle(doc, 260, 40, 45);
    addCircle(doc, 260, 40, 15);
    addText(doc, 225, -22, 'Flange_B / AISI 304L t=3mm x12');

    // Part 3: 4 loose LINE segments forming a closed 90x60 rectangle + aluminum MTEXT
    const p3 = [
      { x: 400, y: 10 },
      { x: 490, y: 10 },
      { x: 490, y: 70 },
      { x: 400, y: 70 },
    ];
    for (let i = 0; i < 4; i++) {
      doc.entities.push({
        ...makeBaseProps(doc),
        id: createId(),
        type: 'line',
        p1: p3[i],
        p2: p3[(i + 1) % 4],
      });
    }
    doc.entities.push({
      ...makeBaseProps(doc),
      id: createId(),
      layer: 'TEXT',
      type: 'mtext',
      position: { x: 400, y: -18 },
      text: 'Bracket_C\\PAlu 5754 2,5mm\\PQty: 6 pcs',
      height: 7,
      width: 100,
      lineSpacing: 1.3,
      rotation: 0,
    });

    // Distant global sheet note that must stay unassigned
    addText(doc, 900, 500, 'ALLE MÅL I MM - TOLERANCE ISO 2768-mK');

    const profile = createDefaultSplitProfile();
    profile.freeFieldName = 'KundeInfo';
    const analysis = analyzeSplitParts(doc, profile);

    expect(analysis.parts.length).toBe(3);
    expect(analysis.unassignedTextIds.length).toBe(1);

    const byName = new Map(analysis.parts.map((p) => [p.parsed.partName, p]));
    const part1 = byName.get('101');
    expect(part1).toBeDefined();
    expect(part1!.holeCount).toBe(2);
    expect(part1!.parsed.material).toBe('S235JR');
    expect(part1!.parsed.thickness).toBe('5mm');
    expect(part1!.parsed.quantity).toBe(4);

    const part2 = byName.get('Flange_B');
    expect(part2).toBeDefined();
    expect(part2!.holeCount).toBe(1);
    expect(part2!.parsed.material).toMatch(/304L/i);
    expect(part2!.parsed.thickness).toBe('3mm');
    expect(part2!.parsed.quantity).toBe(12);

    const part3 = byName.get('Bracket_C');
    expect(part3).toBeDefined();
    expect(part3!.parsed.material).toMatch(/Alu\s*5754/i);
    expect(part3!.parsed.thickness).toBe('2.5mm');
    expect(part3!.parsed.quantity).toBe(6);

    // Build full ZIP export batch and verify every artifact + BOM CSV + manifest JSON
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    expect(batch.artifacts.length).toBe(3);
    expect(batch.zip).toBeDefined();
    expect(batch.bomCsv).toBeDefined();
    expect(batch.bomCsv!.content.startsWith('\uFEFF')).toBe(true);
    expect(batch.bomCsv!.content).toContain('KundeInfo');
    expect(batch.bomCsv!.content).toContain('S235JR');

    const zipMap = readZipArchiveEntries(batch.zip!.bytes);
    expect(zipMap.size).toBe(5); // 3 DXF files + BOM CSV + manifest JSON

    // Verify exported DXF for Part 1 has NO text entities, AC1024 header, origin moved to (0,0), and round-trips customProperties!
    const art1 = batch.artifacts.find((a) => a.partName === '101')!;
    expect(art1.doc.entities.some((e) => e.type === 'text' || e.type === 'mtext')).toBe(false);
    expect(art1.doc.customProperties?.KundeInfo).toBe('Pos 101 - S235JR 5mm - 4 stk');
    expect(art1.doc.customProperties?.Material).toBe('S235JR');
    expect(art1.doc.customProperties?.Quantity).toBe('4');

    const dxfText = new TextDecoder().decode(art1.serialized.bytes);
    expect(dxfText).toContain('AC1024');
    expect(dxfText).toContain('$CUSTOMPROPERTYTAG');
    expect(dxfText).toContain('$CUSTOMPROPERTY');
    const reparsed = parseDxf(dxfText, art1.serialized.fileName);
    expect(reparsed.customProperties?.KundeInfo).toBe('Pos 101 - S235JR 5mm - 4 stk');
    expect(reparsed.customProperties?.Material).toBe('S235JR');
    expect(reparsed.customProperties?.Quantity).toBe('4');

    const poly = reparsed.entities.find((e) => e.type === 'polyline');
    expect(poly).toBeDefined();
    if (poly && poly.type === 'polyline') {
      const minX = Math.min(...poly.vertices.map((v) => v.x));
      const minY = Math.min(...poly.vertices.map((v) => v.y));
      expect(minX).toBeCloseTo(0, 4);
      expect(minY).toBeCloseTo(0, 4);
    }
  });

  it('R1-P0 regression: NEVER classifies a real plate with 2 bolt holes + 2 interior texts as a border frame', () => {
    const doc = createBlankDocument('LabelledPlateWithHoles', 'mm');
    // 200x100 plate with 2 Ø10 bolt holes and 2 separate text labels placed INSIDE the plate
    addRect(doc, 0, 0, 200, 100);
    addCircle(doc, 30, 50, 5);
    addCircle(doc, 170, 50, 5);
    addText(doc, 75, 62, 'Pos 1');
    addText(doc, 75, 40, 'S235 5mm 2 stk');

    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);

    expect(analysis.frames.length).toBe(0);
    expect(analysis.parts.length).toBe(1);
    expect(analysis.parts[0].holeCount).toBe(2);
    expect(analysis.parts[0].parsed.partName).toBe('1');
    expect(analysis.parts[0].parsed.material).toBe('S235');
    expect(analysis.parts[0].parsed.thickness).toBe('5mm');
    expect(analysis.parts[0].parsed.quantity).toBe(2);
  });

  it('detects both single and concentric double-line enclosing drawing border frames', () => {
    // Case A: Classic ISO/DIN double-line border on explicit BORDER/FRAME layer -> auto-ignored with 0 clicks
    const doc = createBlankDocument('DoubleFramedSheet', 'mm');
    addRect(doc, -60, -60, 520, 320, 'BORDER');
    addRect(doc, -50, -50, 500, 300, 'BORDER');

    // Part A (plate with 4 bolt holes)
    addRect(doc, 0, 0, 120, 100);
    addCircle(doc, 20, 20, 6);
    addCircle(doc, 100, 20, 6);
    addCircle(doc, 20, 80, 6);
    addCircle(doc, 100, 80, 6);
    addText(doc, 10, -18, 'Plade_A S235 8mm 2 stk');

    // Part B (plate with 1 hole)
    addRect(doc, 200, 0, 120, 100);
    addCircle(doc, 260, 50, 15);
    addText(doc, 210, -18, 'Plade_B 304 4mm 6 stk');

    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);

    expect(analysis.frames.length).toBe(2);
    expect(analysis.frames.every((f) => f.ignored)).toBe(true);
    expect(analysis.parts.length).toBe(2);
    expect(analysis.parts.find((p) => p.parsed.partName === 'Plade_A')?.holeCount).toBe(4);
    expect(analysis.parts.find((p) => p.parsed.partName === 'Plade_B')?.holeCount).toBe(1);

    // Case B: Double-line border drawn on layer 0 -> surfaced as opt-in suggestion (protects thin gaskets!),
    // and checking the outer frame peels BOTH concentric borders in 1 click!
    const docLayer0 = createBlankDocument('DoubleFramedLayer0', 'mm');
    addRect(docLayer0, -60, -60, 520, 320, '0');
    addRect(docLayer0, -50, -50, 500, 300, '0');
    addRect(docLayer0, 0, 0, 120, 100);
    addCircle(docLayer0, 20, 20, 6);
    addText(docLayer0, 10, -18, 'Plade_A S235 8mm 2 stk');
    addRect(docLayer0, 200, 0, 120, 100);
    addCircle(docLayer0, 260, 50, 15);
    addText(docLayer0, 210, -18, 'Plade_B 304 4mm 6 stk');

    const a0 = analyzeSplitParts(docLayer0, profile);
    // Order-sheet double border around production-labelled parts with holes is held out by default (1-click reversible!)
    expect(a0.frames.length).toBe(2);
    expect(a0.frames.every((f) => f.ignored)).toBe(true);
    expect(a0.parts.length).toBe(2);
    const a0Restored = analyzeSplitParts(docLayer0, profile, {
      overrides: { frameIgnoreOverrides: { [a0.frames[0].id]: false } },
    });
    expect(a0Restored.frames[0].ignored).toBe(false);
  });

  it('R1-P0 regression: preserves bend lines, strips internal text, and avoids duplicating geometry in multi-part blocks (polylines & chained LINEs)', () => {
    const doc = createBlankDocument('BlockMultiParts', 'mm');
    const mkLine = (x1: number, y1: number, x2: number, y2: number, layer = '0') => ({
      ...makeBaseProps(doc),
      id: createId(),
      layer,
      type: 'line' as const,
      p1: { x: x1, y: y1 },
      p2: { x: x2, y: y2 },
    });

    // Block containing 2 separate parts made of loose LINEs + an internal bend line on Part 1 + internal TEXT labels
    doc.blocks.SheetBlock = {
      name: 'SheetBlock',
      basePoint: { x: 0, y: 0 },
      entities: [
        // Part 1: 100x60 rectangle from 4 LINEs + interior bend line
        mkLine(0, 0, 100, 0),
        mkLine(100, 0, 100, 60),
        mkLine(100, 60, 0, 60),
        mkLine(0, 60, 0, 0),
        mkLine(50, 5, 50, 55, 'BEND'),
        {
          ...makeBaseProps(doc),
          id: createId(),
          layer: 'TEXT',
          type: 'text',
          position: { x: 10, y: -15 },
          text: 'Pos 1 S235 4mm 3 stk',
          height: 6,
          rotation: 0,
          align: 'left',
        },
        // Part 2: 80x50 rectangle at x=200 from 4 LINEs
        mkLine(200, 0, 280, 0),
        mkLine(280, 0, 280, 50),
        mkLine(280, 50, 200, 50),
        mkLine(200, 50, 200, 0),
        {
          ...makeBaseProps(doc),
          id: createId(),
          layer: 'TEXT',
          type: 'text',
          position: { x: 205, y: -15 },
          text: 'Pos 2 304L 2mm 7x',
          height: 6,
          rotation: 0,
          align: 'left',
        },
      ],
    };

    doc.entities.push({
      ...makeBaseProps(doc),
      id: createId(),
      type: 'insert',
      blockName: 'SheetBlock',
      position: { x: 50, y: 50 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    });

    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);
    expect(analysis.parts.length).toBe(2);

    const resolved = resolveSplitPartsForExport(doc, analysis, profile);
    const doc1 = buildSplitPartDocument(doc, resolved[0], profile);
    const doc2 = buildSplitPartDocument(doc, resolved[1], profile);

    // Part 1 MUST retain its 4 outline lines + 1 interior BEND line (5 lines, 0 texts, 0 inserts)
    expect(doc1.entities.length).toBe(5);
    expect(doc1.entities.some((e) => e.layer === 'BEND')).toBe(true);
    expect(doc1.entities.some((e) => e.type === 'text' || e.type === 'insert')).toBe(false);
    expect(doc1.customProperties?.Material).toBe('S235');
    expect(doc1.customProperties?.Quantity).toBe('3');

    // Part 2 MUST contain ONLY its own 4 outline lines (NOT Part 1!) AND shifted cleanly to minX = 0 (never negative!)
    expect(doc2.entities.length).toBe(4);
    expect(doc2.entities.some((e) => e.type === 'text' || e.type === 'insert')).toBe(false);
    expect(doc2.customProperties?.Material).toMatch(/304L/i);
    expect(doc2.customProperties?.Quantity).toBe('7');
    const doc2Xs = doc2.entities.flatMap((e) => (e.type === 'line' ? [e.p1.x, e.p2.x] : []));
    expect(Math.min(...doc2Xs)).toBeCloseTo(0, 4);
    expect(Math.max(...doc2Xs)).toBeCloseTo(80, 4);
  });

  it('supports by-block mode with ATTRIB extraction and strips attributes & internal text on delete/move-to-property', () => {
    const doc = createBlankDocument('ByBlockAttrs', 'mm');
    doc.blocks.PartBlock = {
      name: 'PartBlock',
      basePoint: { x: 0, y: 0 },
      attDefs: [
        { tag: 'MAT', prompt: 'Material', defaultValue: 'S235', position: { x: 5, y: 5 }, height: 5 },
      ],
      entities: [
        {
          ...makeBaseProps(doc),
          id: createId(),
          type: 'polyline',
          closed: true,
          vertices: [
            { x: 0, y: 0 },
            { x: 60, y: 0 },
            { x: 60, y: 40 },
            { x: 0, y: 40 },
          ],
        },
        {
          ...makeBaseProps(doc),
          id: createId(),
          layer: 'TEXT',
          type: 'text',
          position: { x: 10, y: 15 },
          text: 'Internal Label',
          height: 5,
          rotation: 0,
          align: 'left',
        },
      ],
    };

    doc.entities.push({
      ...makeBaseProps(doc),
      id: createId(),
      type: 'insert',
      blockName: 'PartBlock',
      position: { x: 100, y: 50 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      attributes: { PART: 'B-99', MAT: 'S355 6mm', QTY: '9 stk' },
    });

    const profile = createDefaultSplitProfile();
    profile.detectionMode = 'by-block';
    profile.resolveBlocks = false;
    profile.textAction = 'move-to-property';

    const analysis = analyzeSplitParts(doc, profile);
    expect(analysis.parts.length).toBe(1);
    expect(analysis.parts[0].parsed.material).toBe('S355');
    expect(analysis.parts[0].parsed.thickness).toBe('6mm');
    expect(analysis.parts[0].parsed.quantity).toBe(9);

    const resolved = resolveSplitPartsForExport(doc, analysis, profile);
    const outDoc = buildSplitPartDocument(doc, resolved[0], profile);
    const ins = outDoc.entities.find((e) => e.type === 'insert');
    expect(ins).toBeDefined();
    if (ins && ins.type === 'insert') {
      expect(ins.attributes).toBeUndefined();
    }
    expect(outDoc.blocks.PartBlock.attDefs).toEqual([]);
    expect(outDoc.blocks.PartBlock.entities.some((e) => e.type === 'text')).toBe(false);
    expect(outDoc.customProperties?.Material).toBe('S355');
  });

  it('R1-P1 regressions: excludes TITLEBLOCK texts, supports noun-first geometry selection with adjacent text, and respects locked layers in cleanup', () => {
    const doc = createBlankDocument('ScopeAndLocks', 'mm');
    doc.layers.push({
      name: 'TITLEBLOCK',
      color: '#94a3b8',
      linetype: 'CONTINUOUS',
      lineweight: 0.18,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    });
    doc.layers.push({
      name: 'LOCKED_TXT',
      color: '#fbbf24',
      linetype: 'CONTINUOUS',
      lineweight: 0.18,
      visible: true,
      frozen: false,
      locked: true,
      printable: true,
    });

    const p1Id = addRect(doc, 0, 0, 100, 60);
    const t1Id = addText(doc, 10, -15, 'Pos 10 S235 4mm 3 stk', 'TEXT');
    const tbId = addText(doc, 10, -5, 'DWG 4711 Rev C', 'TITLEBLOCK');
    const p2Id = addRect(doc, 220, 0, 100, 60);
    const t2LockedId = addText(doc, 225, -15, 'Pos 20 304L 3mm 5x', 'LOCKED_TXT');

    const profile = createDefaultSplitProfile();

    // 1. TITLEBLOCK text is excluded from candidate texts
    const full = analyzeSplitParts(doc, profile);
    expect(full.texts.some((t) => t.id === tbId)).toBe(false);

    // 2. Noun-first selection of ONLY part 1 geometry still finds adjacent visible text t1Id!
    const selOnly = analyzeSplitParts(doc, profile, { entityIds: [p1Id] });
    expect(selOnly.parts.length).toBe(1);
    expect(selOnly.parts[0].textIds).toContain(t1Id);
    expect(selOnly.parts[0].parsed.material).toBe('S235');
    expect(selOnly.parts[0].parsed.quantity).toBe(3);

    // 3. Cleanup respects locked layers (deletes t1Id, keeps t2LockedId and tbId!) and stores multi-part summary props
    expect(p2Id).toBeTruthy();
    const cleaned = applySplitTextCleanupToDocument(doc, full, profile);
    expect(cleaned.affectedTextCount).toBe(1);
    expect(cleaned.skippedLockedCount).toBe(1);
    expect(cleaned.doc.entities.some((e) => e.id === t1Id)).toBe(false);
    expect(cleaned.doc.entities.some((e) => e.id === t2LockedId)).toBe(true);
    expect(cleaned.doc.entities.some((e) => e.id === tbId)).toBe(true);
    expect(cleaned.doc.customProperties?.SplitPart_01).toContain('S235');
  });

  it('R1-P1 parser regressions: handles word boundaries, 100x200 dims, N101, PL 5, Rustfri 1.4301, empty delimiter slots, and ÆØÅ', () => {
    const profile = createDefaultSplitProfile();
    const parseSingle = (text: string) => {
      const doc = createBlankDocument('ParseProbe', 'mm');
      addRect(doc, 0, 0, 100, 60);
      addText(doc, 10, -15, text);
      return analyzeSplitParts(doc, profile).parts[0].parsed;
    };

    // Word boundary guards (never slice inside "Note", "Position", "Delvis", "Identisk")
    expect(parseSingle('Note: deburr').partName).not.toBe('te');
    expect(parseSingle('Position 3').partName).not.toBe('ition');
    expect(parseSingle('Delvis bukket').partName).not.toBe('vis');
    expect(parseSingle('Identisk med pos 4').partName).toBe('4');

    // Dimensions never misread as quantity
    const dimPlate = parseSingle('Plade 100 x 200');
    expect(dimPlate.quantity).toBe(1);
    expect(dimPlate.quantityMatched).toBe(false);

    const dim3d = parseSingle('100 x 50 x 5 mm');
    expect(dim3d.quantity).toBe(1);
    expect(dim3d.thickness).toBe('5mm');

    // Single-letter N101 never stolen as qty=101
    const nCode = parseSingle('N101 - S235 5mm - 4 stk');
    expect(nCode.quantity).toBe(4);
    expect(nCode.material).toBe('S235');

    // Compound material & finish word not demoted to partName
    const rustfri = parseSingle('Rustfri 1.4301 3mm 6 stk');
    expect(rustfri.material).toBe('Rustfri 1.4301');
    expect(rustfri.partName).toBe('Part_01');

    const galv = parseSingle('S235JR / 5mm / 4 stk / Galvaniseret');
    expect(galv.material).toBe('S235JR');
    expect(galv.partName).toBe('Part_01');

    // Nordic PL 5 thickness & ÆØÅ part name
    const nordic = parseSingle('Emne: Plåde_ÆØÅ - PL 5 - 2 stk');
    expect(nordic.partName).toBe('Plåde_ÆØÅ');
    expect(nordic.thickness).toBe('5mm');
    expect(nordic.quantity).toBe(2);

    // PC-01 part code not misclassified as Polycarbonate
    const pcCode = parseSingle('PC-01 / S235 / 4mm / 2x');
    expect(pcCode.material).toBe('S235');

    // Delimiter mode preserves empty positional slots ("P01;;5mm;3")
    const delimDoc = createBlankDocument('EmptySlots', 'mm');
    addRect(delimDoc, 0, 0, 80, 50);
    addText(delimDoc, 5, -15, 'P01;;5mm;3');
    const delimProfile = createDefaultSplitProfile();
    delimProfile.parseMode = 'delimiter';
    delimProfile.delimiter = ';';
    delimProfile.delimiterSlots = ['partName', 'material', 'thickness', 'quantity'];
    const parsedDelim = analyzeSplitParts(delimDoc, delimProfile).parts[0].parsed;
    expect(parsedDelim).toMatchObject({
      partName: 'P01',
      material: '',
      thickness: '5mm',
      quantity: 3,
    });
  });

  it('R1-P1/P2 security & hardening: ReDoS scanner, prototype-safe templates, CSV injection & ; delimiter, DXF/F2D/SVG round-trip, merge text remap, and 2k-entity perf', () => {
    // ReDoS scanner blocks nested/alternation/backref/lookbehind bypasses
    expect(compileSafeUserRegex('(a+)+').error).toBeTruthy();
    expect(compileSafeUserRegex('((a+))+$').error).toBeTruthy();
    expect(compileSafeUserRegex('(a|a)+$').error).toBeTruthy();
    expect(compileSafeUserRegex('(a{1,5})+').error).toBeTruthy();
    expect(compileSafeUserRegex('(\\w+)\\1+').error).toBeTruthy();
    expect(compileSafeUserRegex('(?<=foo)bar').error).toBeTruthy();
    expect(compileSafeUserRegex('P-(\\d+)').regex).toBeInstanceOf(RegExp);

    // Prototype-safe template lookup + Windows reserved device names
    const rendered = renderSplitTemplate('{constructor}_{toString}_{part}', {
      part: 'CON',
      index: 1,
      material: '',
      thickness: '',
      qty: 1,
      raw: '',
      remainder: '',
      source: 'S',
      width: 10,
      height: 10,
    });
    expect(rendered).toBe('__CON');
    expect(
      renderSplitFileNameStem('{part}', {
        part: 'CON',
        index: 1,
        material: '',
        thickness: '',
        qty: 1,
        raw: '',
        remainder: '',
        source: 'S',
        width: 10,
        height: 10,
      }),
    ).toBe('_CON');

    // CSV formula injection neutralization & semicolon delimiter
    expect(escapeCsvCell('=1+1', ';')).toBe("'=1+1");
    expect(escapeCsvCell('+HYPERLINK("x")', ';')).toBe('"\'+HYPERLINK(""x"")"');
    expect(escapeCsvCell('-12.5', ',')).toBe('-12.5');

    // Shared custom property limits prevent saving an un-reopenable .f2d
    const huge = sanitizeCustomProperties({ Note: 'x'.repeat(CUSTOM_PROPERTY_MAX_VALUE_LEN + 500) });
    expect(huge.Note.length).toBe(CUSTOM_PROPERTY_MAX_VALUE_LEN);
    const bigDoc = createBlankDocument('HugeProp', 'mm');
    bigDoc.customProperties = huge;
    expect(deserializeProject(serializeProject(bigDoc), 'huge.f2d').customProperties?.Note.length).toBe(
      CUSTOM_PROPERTY_MAX_VALUE_LEN,
    );

    // DXF custom properties: empty values, multiline, Danish chars, and interleaved header var resilience
    const dxfDoc = createBlankDocument('DxfProps', 'mm');
    addRect(dxfDoc, 0, 0, 50, 50);
    dxfDoc.customProperties = { Provenu: 'Rustfrit stål Ø12\n8 stk — æøå', EmptyField: '' };
    const dxfStr = writeDxf(dxfDoc);
    expect(dxfStr).toContain('AC1024');
    const parsedDxf = parseDxf(dxfStr, 'props.dxf');
    expect(parsedDxf.customProperties?.Provenu).toBe('Rustfrit stål Ø12\n8 stk — æøå');
    expect(parsedDxf.customProperties?.EmptyField).toBe('');

    // SVG metadata uses element text content so multiline values survive XML attribute normalization
    const svg = exportDocumentToSvg(dxfDoc);
    expect(svg).toContain('<desk2d:property name="Provenu">Rustfrit stål Ø12\n8 stk — æøå</desk2d:property>');

    // Manual text assignment survives part merging & layer names with '+' stay intact
    const mergeDoc = createBlankDocument('MergePlusLayer', 'mm');
    addRect(mergeDoc, 0, 0, 50, 50, 'S355J2+N');
    addRect(mergeDoc, 120, 0, 50, 50, 'S235');
    const farText = addText(mergeDoc, 400, 400, 'ManualNote 4x');
    const byLayerProf = createDefaultSplitProfile();
    byLayerProf.detectionMode = 'by-layer';
    const initLayer = analyzeSplitParts(mergeDoc, byLayerProf);
    const remapped = remapOverridesAfterMerge(
      { textAssignments: { [farText]: initLayer.parts[0].id } },
      [initLayer.parts[0].id, initLayer.parts[1].id],
      `merged-${initLayer.parts[0].id}+${initLayer.parts[1].id}`,
    );
    const afterMerge = analyzeSplitParts(mergeDoc, byLayerProf, {
      overrides: {
        ...remapped,
        mergedGroups: [[initLayer.parts[0].id, initLayer.parts[1].id]],
      },
    });
    expect(afterMerge.parts.length).toBe(1);
    expect(afterMerge.parts[0].mergedFromIds).toEqual([initLayer.parts[0].id, initLayer.parts[1].id]);
    expect(afterMerge.parts[0].textIds).toContain(farText);

    // Performance: 2,000 open lines in proximity-clusters completes swiftly via O(N log N) sweep-and-prune
    const perfDoc = createBlankDocument('Perf2000', 'mm');
    for (let i = 0; i < 2000; i++) {
      const col = i % 50;
      const row = Math.floor(i / 50);
      perfDoc.entities.push({
        ...makeBaseProps(perfDoc),
        id: `l-${i}`,
        type: 'line',
        p1: { x: col * 30, y: row * 30 },
        p2: { x: col * 30 + 10, y: row * 30 + 10 },
      });
    }
    const perfProf = createDefaultSplitProfile();
    perfProf.detectionMode = 'proximity-clusters';
    const t0 = cpuNow();
    const perfRes = analyzeSplitParts(perfDoc, perfProf);
    const elapsedMs = cpuNow() - t0;
    expect(perfRes.parts.length).toBe(2000);
    expect(elapsedMs).toBeLessThan(1500);
  });

  it('cleans MTEXT codes, collapses empty filename tokens, omits disabled parts from dedup, and persists custom profiles', () => {
    expect(cleanCadAnnotationText('{\\fArial|b1;Pos 1}\\P%%c20 S235\\P4 stk')).toBe('Pos 1\nØ20 S235\n4 stk');

    const doc = createBlankDocument('DedupEnabled', 'mm');
    addRect(doc, 0, 0, 50, 50);
    addRect(doc, 100, 0, 50, 50);
    const profile = createDefaultSplitProfile();
    profile.fileNameTemplate = 'SameName';
    const analysis = analyzeSplitParts(doc, profile);
    const resolved = resolveSplitPartsForExport(doc, analysis, profile, {
      [analysis.parts[0].id]: { enabled: false },
      [analysis.parts[1].id]: { enabled: true },
    });
    // Disabled part #1 must NOT steal `SameName.dxf` from enabled part #2!
    expect(resolved[1].fileName).toBe('SameName.dxf');

    const store = makeMemoryStorage();
    const custom = createDefaultSplitProfile(';');
    custom.id = 'cust-acme';
    custom.name = 'Acme Laser';
    custom.builtIn = false;
    custom.freeFieldName = 'AcmeNote';
    writeCustomSplitProfiles([custom], store);

    const loaded = readCustomSplitProfiles(store);
    expect(loaded.length).toBe(1);
    expect(loaded[0].name).toBe('Acme Laser');
    expect(loaded[0].freeFieldName).toBe('AcmeNote');
    expect(loaded[0].csvDelimiter).toBe(';');
    expect(validateSplitProfile(null)).toBeNull();
  });

  // =========================================================================
  // Round 2 Regression Suite (Border Frames, Blocks, Parser, Origin, Cleanup)
  // =========================================================================

  it('keeps a plate with 4 concentric countersinks as 1 part with all 8 circles (never a border frame)', () => {
    const doc = createBlankDocument('CountersinkPlate', 'mm');
    addRect(doc, 0, 0, 200, 100);
    // 4 countersunk bolt holes: each has outer countersink circle (r=10) + inner through-hole (r=5)
    for (const [cx, cy] of [
      [30, 30],
      [170, 30],
      [30, 70],
      [170, 70],
    ]) {
      addCircle(doc, cx, cy, 10);
      addCircle(doc, cx, cy, 5);
    }
    addText(doc, 100, -18, 'Pos 7 - S355 10mm - 2 stk');

    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);

    expect(analysis.parts.length).toBe(1);
    expect(analysis.frames.filter((f) => f.ignored).length).toBe(0);
    expect(analysis.parts[0].width).toBeCloseTo(200, 1);
    expect(analysis.parts[0].height).toBeCloseTo(100, 1);
    // Outer rect + all 8 concentric circles stay inside the single part
    expect(analysis.parts[0].entities.length).toBe(9);
  });

  it('never silently drops a plate with 2 rectangular cutouts and interior labels (suggests optional frame for larger cutouts)', () => {
    // Case A: 200x100 plate with two 41x20 rectangular cutouts + labels -> kept as 1 plate cleanly
    const docSmall = createBlankDocument('CutoutPlate41x20', 'mm');
    addRect(docSmall, 0, 0, 200, 100);
    addRect(docSmall, 25, 40, 41, 20);
    addRect(docSmall, 130, 40, 41, 20);
    addText(docSmall, 30, 48, 'VENT A');
    addText(docSmall, 135, 48, 'VENT B');

    const profile = createDefaultSplitProfile();
    const analysisSmall = analyzeSplitParts(docSmall, profile);
    expect(analysisSmall.parts.length).toBe(1);
    expect(analysisSmall.parts[0].width).toBeCloseTo(200, 1);
    expect(analysisSmall.parts[0].height).toBeCloseTo(100, 1);

    // Case B: 200x100 plate with two larger 60x30 cutouts + labels -> STILL preserved by default,
    // AND surfaced as an opt-in suggestion (autoSuggested: true, ignored: false)
    const docLarge = createBlankDocument('CutoutPlate60x30', 'mm');
    addRect(docLarge, 0, 0, 200, 100);
    addRect(docLarge, 20, 35, 60, 30);
    addRect(docLarge, 120, 35, 60, 30);
    addText(docLarge, 30, 48, 'VENT A');
    addText(docLarge, 130, 48, 'VENT B');

    const analysisLarge = analyzeSplitParts(docLarge, profile);
    expect(analysisLarge.parts.length).toBe(1);
    expect(analysisLarge.parts[0].width).toBeCloseTo(200, 1);
    expect(analysisLarge.parts[0].height).toBeCloseTo(100, 1);
    const suggested = analysisLarge.frames.find((f) => f.autoSuggested);
    expect(suggested).toBeDefined();
    expect(suggested?.ignored).toBe(false);

    // If user explicitly checks "Ignore border frame", it peels cleanly into the 2 inner shapes
    const overridden = analyzeSplitParts(docLarge, profile, {
      overrides: { frameIgnoreOverrides: { [suggested!.id]: true } },
    });
    expect(overridden.parts.length).toBe(2);
  });

  it('assigns text inside a ring cutout to the nested part inside the hole, not the enclosing ring', () => {
    const doc = createBlankDocument('PartInHole', 'mm');
    // Outer ring: 300x300 with a 200x200 central cutout
    addRect(doc, 0, 0, 300, 300);
    addRect(doc, 50, 50, 200, 200);
    addText(doc, 10, 20, 'Pos 01 - OuterRing');

    // Two smaller parts nested inside the 200x200 central cutout (with labels inside each)
    addRect(doc, 70, 80, 60, 50);
    addText(doc, 80, 100, 'Pos 02 - InnerA');
    addRect(doc, 155, 80, 60, 50);
    addText(doc, 165, 100, 'Pos 03 - InnerB');

    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);

    expect(analysis.parts.length).toBe(3);
    const byName = new Map(analysis.parts.map((p) => [p.parsed.partName, p]));
    expect(byName.get('01 OuterRing')?.width).toBeCloseTo(300, 1);
    expect(byName.get('02 InnerA')?.width).toBeCloseTo(60, 1);
    expect(byName.get('03 InnerB')?.width).toBeCloseTo(60, 1);
  });

  it('excludes hidden/frozen layer entities inside exploded blocks from both geometry and text parsing', () => {
    const doc = createBlankDocument('HiddenBlockLayer', 'mm');
    doc.layers.push({
      name: 'HIDDEN_NOTES',
      color: '#64748b',
      linetype: 'CONTINUOUS',
      lineweight: 0.18,
      visible: false,
      frozen: false,
      locked: false,
      printable: false,
    });
    doc.blocks['BLK_HID'] = {
      name: 'BLK_HID',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...makeBaseProps(doc),
          id: createId(),
          layer: '0',
          type: 'polyline',
          closed: true,
          vertices: [
            { x: 0, y: 0 },
            { x: 100, y: 0 },
            { x: 100, y: 50 },
            { x: 0, y: 50 },
          ],
        },
        // Hidden circle and hidden qty text must NOT appear in exported part or metadata
        {
          ...makeBaseProps(doc),
          id: createId(),
          layer: 'HIDDEN_NOTES',
          type: 'circle',
          center: { x: 50, y: 25 },
          radius: 10,
        },
        {
          ...makeBaseProps(doc),
          id: createId(),
          layer: 'HIDDEN_NOTES',
          type: 'text',
          position: { x: 10, y: -15 },
          text: 'Qty: 64',
          height: 6,
          rotation: 0,
          align: 'left',
        },
      ],
    };
    doc.entities.push({
      ...makeBaseProps(doc),
      id: createId(),
      layer: '0',
      type: 'insert',
      blockName: 'BLK_HID',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    });
    addText(doc, 10, -20, 'Pos 5 - S235 4mm - 3 stk');

    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);

    expect(analysis.parts.length).toBe(1);
    expect(analysis.parts[0].holeCount).toBe(0);
    expect(analysis.parts[0].entities.some((e) => e.type === 'circle')).toBe(false);
    expect(analysis.parts[0].parsed.quantity).toBe(3);
  });

  it('aligns by-block origin strictly to cutting geometry when internal block text is stripped and honors includeBlockAttributes=false', () => {
    const doc = createBlankDocument('BlockOriginTest', 'mm');
    doc.blocks['BRACKET'] = {
      name: 'BRACKET',
      basePoint: { x: 0, y: 0 },
      attDefs: [
        {
          tag: 'MAT',
          prompt: 'Material',
          defaultValue: '304L',
          position: { x: -70, y: -85 },
          height: 5,
          rotation: 0,
        },
      ],
      entities: [
        {
          ...makeBaseProps(doc),
          id: createId(),
          layer: '0',
          type: 'polyline',
          closed: true,
          vertices: [
            { x: 10, y: 20 },
            { x: 110, y: 20 },
            { x: 110, y: 70 },
            { x: 10, y: 70 },
          ],
        },
        {
          ...makeBaseProps(doc),
          id: createId(),
          layer: '0',
          type: 'text',
          position: { x: -70, y: -85 },
          text: 'Pos 9 - S235 6mm - 2 stk',
          height: 6,
          rotation: 0,
          align: 'left',
        },
      ],
    };
    doc.entities.push({
      ...makeBaseProps(doc),
      id: createId(),
      layer: '0',
      type: 'insert',
      blockName: 'BRACKET',
      position: { x: 100, y: 200 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      attributes: { MAT: '316L', QTY: '99 stk' },
    });

    const profile = createDefaultSplitProfile();
    profile.detectionMode = 'by-block';
    profile.includeBlockAttributes = false;
    profile.textAction = 'move-to-property';
    profile.originMode = 'origin-bottom-left';

    const analysis = analyzeSplitParts(doc, profile);
    expect(analysis.parts.length).toBe(1);
    // Attribute values (316L / 99 stk) MUST be ignored when includeBlockAttributes=false
    expect(analysis.parts[0].parsed.material).toBe('S235');
    expect(analysis.parts[0].parsed.quantity).toBe(2);

    const resolved = resolveSplitPartsForExport(doc, analysis, profile);
    const partDoc = buildSplitPartDocument(doc, resolved[0], profile);
    // Exported block contour MUST sit at exact origin (0, 0), NOT shifted by the stripped text at (-70, -85)!
    const bb = entityBBox(partDoc.entities[0], partDoc);
    expect(bb.minX).toBeCloseTo(0, 2);
    expect(bb.minY).toBeCloseTo(0, 2);
    expect(bb.maxX).toBeCloseTo(100, 2);
    expect(bb.maxY).toBeCloseTo(50, 2);
  });

  it('parses imperial fraction thickness, 3D dimensions, per-leg dimensions, and newline delimiter empty slots accurately', () => {
    const profile = createDefaultSplitProfile();

    const makeStub = (text: string) => [
      {
        id: 't1',
        sourceEntityId: 't1',
        kind: 'mtext' as const,
        layer: '0',
        rawText: text,
        cleanText: cleanCadAnnotationText(text),
        bbox: { minX: 0, minY: 0, maxX: 10, maxY: 5 },
        anchor: { x: 5, y: 2.5 },
        assignedPartId: 'p1',
        distanceToPart: 1,
        matchReason: 'nearest' as const,
      },
    ];

    // 1. Imperial fractional thickness preserves "in" unit
    const frac = parsePartMetadataFromTexts(makeStub('P01 - A36 3/16" - 4 pcs'), profile, 1);
    expect(frac.thickness).toBe('3/16in');

    // 2. Per-leg 2D dimension chain must NOT be misread as thickness
    const dim2d = parsePartMetadataFromTexts(makeStub('P02 - 100mm x 200mm - S235 - 2 stk'), profile, 2);
    expect(dim2d.thickness).toBe('');

    // 3. 3D dimension chain picks the smallest number (plate thickness), not the length
    const dim3d = parsePartMetadataFromTexts(makeStub('P03 - 100 x 200 x 5 mm - S235'), profile, 3);
    expect(dim3d.thickness).toBe('5mm');

    // 4. Newline delimiter mode preserves blank slot positions ("P01\n\n5mm\n3")
    const delimProfile = createDefaultSplitProfile();
    delimProfile.parseMode = 'delimiter';
    delimProfile.delimiter = '\n';
    delimProfile.delimiterSlots = ['partName', 'material', 'thickness', 'quantity'];
    const blankSlotText = makeStub('P01\\P\\P5mm\\P3');
    const parsedBlank = parsePartMetadataFromTexts(blankSlotText, delimProfile, 1);
    expect(parsedBlank.partName).toBe('P01');
    expect(parsedBlank.material).toBe('');
    expect(parsedBlank.thickness).toBe('5mm');
    expect(parsedBlank.quantity).toBe(3);
  });

  it('prevents duplicate DIMENSION entities, aligns origin to cutting geometry, and never deletes dimensions during cleanup', () => {
    const doc = createBlankDocument('DimSafety', 'mm');
    addRect(doc, 50, 50, 100, 60);
    doc.entities.push({
      ...makeBaseProps(doc),
      id: 'dim-1',
      layer: '0',
      type: 'dimension',
      dimType: 'linear',
      p1: { x: 50, y: 50 },
      p2: { x: 150, y: 50 },
      textPos: { x: 100, y: 20 },
      textOverride: 'S235 6mm 2 stk',
    });

    const profile = createDefaultSplitProfile();
    profile.keepDimensions = true;
    profile.includeDimensionsAsText = true;
    profile.textAction = 'keep';
    profile.originMode = 'origin-bottom-left';

    const analysis = analyzeSplitParts(doc, profile);
    const resolved = resolveSplitPartsForExport(doc, analysis, profile);
    const partDoc = buildSplitPartDocument(doc, resolved[0], profile);

    // Only ONE dimension entity (no duplicate!)
    const dims = partDoc.entities.filter((e) => e.type === 'dimension');
    expect(dims.length).toBe(1);
    // Cutting rectangle shifted to exact (0, 0), NOT offset by the dimension line at y=20!
    const rect = partDoc.entities.find((e) => e.type === 'polyline');
    expect(rect && rect.type === 'polyline' && rect.vertices[0].x).toBeCloseTo(0, 2);
    expect(rect && rect.type === 'polyline' && rect.vertices[0].y).toBeCloseTo(0, 2);

    // Cleanup with delete-only MUST NOT delete the DIMENSION entity
    profile.textAction = 'delete-only';
    const cleaned = applySplitTextCleanupToDocument(doc, analysis, profile);
    expect(cleaned.doc.entities.some((e) => e.id === 'dim-1')).toBe(true);
    expect(cleaned.affectedTextCount).toBe(0);
  });

  it('blocks active cleanup at the 256 custom property limit without deleting text, and preserves properties on move-to-layer', () => {
    const doc = createBlankDocument('PropLimitTest', 'mm');
    addRect(doc, 0, 0, 100, 50);
    addText(doc, 10, -15, 'Pos 1 - S235 5mm - 2 stk');
    doc.customProperties = {};
    for (let i = 0; i < CUSTOM_PROPERTY_MAX_COUNT; i++) {
      doc.customProperties[`ExistingKey_${i}`] = `Val_${i}`;
    }

    const profile = createDefaultSplitProfile();
    profile.textAction = 'move-to-property';
    const analysis = analyzeSplitParts(doc, profile);
    const resolved = resolveSplitPartsForExport(doc, analysis, profile);

    const preview = countSplitCleanupTargets(doc, resolved);
    expect(preview.blockedByPropertyLimit).toBe(true);
    expect(preview.affectedTextCount).toBe(0);

    const cleaned = applySplitTextCleanupToDocument(doc, analysis, profile);
    expect(cleaned.blockedByPropertyLimit).toBe(true);
    expect(cleaned.affectedTextCount).toBe(0);
    // Source text entity MUST still be intact (zero data loss!)
    expect(cleaned.doc.entities.filter((e) => e.type === 'text').length).toBe(1);

    // Under move-to-layer, source customProperties MUST remain untouched
    const doc2 = createBlankDocument('MoveLayerProps', 'mm');
    addRect(doc2, 0, 0, 100, 50);
    addText(doc2, 10, -15, 'Pos 1 - S235 5mm - 2 stk');
    doc2.customProperties = { CustomerOrder: 'ORD-42' };
    const moveProf = createDefaultSplitProfile();
    moveProf.textAction = 'move-to-layer';
    const a2 = analyzeSplitParts(doc2, moveProf);
    const c2 = applySplitTextCleanupToDocument(doc2, a2, moveProf);
    expect(c2.affectedTextCount).toBe(1);
    expect(c2.doc.customProperties).toEqual({ CustomerOrder: 'ORD-42' });
  });

  it('guards dotted Windows reserved filenames, explicit AC1015 DXF version, tabs, valueless interleaved header vars, and ReDoS optional quantifiers', () => {
    // 1. Dotted Windows reserved device names (CON.cut -> _CON.cut)
    const stem = renderSplitFileNameStem('{part}', {
      part: 'CON.cut',
      index: 1,
      material: '',
      thickness: '',
      qty: 1,
      raw: '',
      remainder: '',
      source: 'S',
      width: 10,
      height: 10,
    });
    expect(stem).toBe('_CON.cut');

    // 2. Explicit AC1015 must NOT emit R2004+ $CUSTOMPROPERTYTAG; default upgrades to AC1024 and round-trips tabs
    const doc = createBlankDocument('DxfCompat', 'mm');
    addRect(doc, 0, 0, 50, 50);
    doc.customProperties = { TabNote: 'Col1\tCol2\nRow2' };
    const r2000 = writeDxf(doc, { version: 'AC1015' });
    expect(r2000).toContain('AC1015');
    expect(r2000).not.toContain('$CUSTOMPROPERTYTAG');

    const defaultDxf = writeDxf(doc);
    expect(defaultDxf).toContain('AC1024');
    const parsedDefault = parseDxf(defaultDxf);
    expect(parsedDefault.customProperties?.TabNote).toBe('Col1\tCol2\nRow2');

    // 3. Valueless interleaved header variable resets pending $CUSTOMPROPERTYTAG
    const forgedDxf = [
      '0', 'SECTION', '2', 'HEADER',
      '9', '$CUSTOMPROPERTYTAG', '1', 'OrphanTag',
      '9', '$CLAYER', '8', '',
      '9', '$CUSTOMPROPERTY', '1', 'ShouldNotBind',
      '0', 'ENDSEC',
      '0', 'SECTION', '2', 'ENTITIES', '0', 'ENDSEC',
      '0', 'EOF',
    ].join('\n');
    const parsedForged = parseDxf(forgedDxf);
    expect(parsedForged.customProperties?.OrphanTag).toBeUndefined();

    // 4. Optional-quantifier catastrophic ReDoS pattern rejected, while safe UI placeholder with (...)? is ACCEPTED!
    const badRegex = compileSafeUserRegex('(a?a?a?a?a?)+b');
    expect(badRegex.regex).toBeNull();
    expect(badRegex.error).toBeTruthy();

    const uiPlaceholder = compileSafeUserRegex('(\\d+(?:[.,]\\d+)?\\s*mm)');
    expect(uiPlaceholder.error).toBeNull();
    expect(uiPlaceholder.regex?.exec('Plate 2,5 mm')?.[1]).toBe('2,5 mm');

    const optUnit = compileSafeUserRegex('(\\d+(?:mm|cm)?)');
    expect(optUnit.error).toBeNull();
    expect(optUnit.regex).not.toBeNull();
  });

  // =========================================================================
  // Round 3 Regression Suite
  // =========================================================================

  it('preserves a plate with 2 large cutouts (1 holding a nested part), surfaces opt-in frames for A3 blanks/flanges, and retains opt-in frames after cleanup', () => {
    const profile = createDefaultSplitProfile();

    // 1. Plate 200x100 with two 80x80 cutouts, one containing a nested 30x30 blank -> outer plate MUST NOT be silently dropped!
    const plateDoc = createBlankDocument('PlateWithNestedCutout', 'mm');
    addRect(plateDoc, 0, 0, 200, 100);
    addRect(plateDoc, 10, 10, 80, 80);
    addRect(plateDoc, 110, 10, 80, 80);
    addRect(plateDoc, 25, 25, 30, 30);
    const plateRes = analyzeSplitParts(plateDoc, profile);
    expect(plateRes.parts.some((p) => Math.abs(p.width - 200) < 1 && Math.abs(p.height - 100) < 1)).toBe(true);
    expect(plateRes.frames.filter((f) => f.ignored).length).toBe(0);

    // 2. A3 sheet border (420x297) on layer 0 around 4 labelled 70x50 blanks -> surfaces opt-in frame (not a dead end!)
    const a3Doc = createBlankDocument('A3Blanks', 'mm');
    addRect(a3Doc, 0, 0, 420, 297);
    const coords = [
      [30, 30],
      [140, 30],
      [30, 140],
      [140, 140],
    ];
    coords.forEach(([x, y], idx) => {
      addRect(a3Doc, x, y, 70, 50);
      addText(a3Doc, x + 10, y + 20, `Pos B${idx + 1} - S235 4mm - 2 stk`);
    });
    const a3Res = analyzeSplitParts(a3Doc, profile);
    expect(a3Res.frames.length).toBe(1);
    expect(a3Res.frames[0].ignored).toBe(true);
    expect(a3Res.parts.length).toBe(4);

    // 3. Clean Active Drawing removes texts -> re-analysis with frozen frameIgnoreOverrides STILL splits into 4 parts!
    const frozenOverrides = { frameIgnoreOverrides: { [a3Res.frames[0].id]: true } };
    const optedIn = analyzeSplitParts(a3Doc, profile, { overrides: frozenOverrides });
    expect(optedIn.parts.length).toBe(4);
    const cleaned = applySplitTextCleanupToDocument(a3Doc, optedIn, profile);
    expect(cleaned.affectedTextCount).toBe(4);
    const afterClean = analyzeSplitParts(cleaned.doc, profile, { overrides: frozenOverrides });
    expect(afterClean.parts.length).toBe(4);
    expect(afterClean.frames[0]?.ignored).toBe(true);
    expect(['manual', 'sparse-layout']).toContain(afterClean.frames[0]?.reasonCode);

    // 4. Concentric circular flanges inside a layer-0 border -> held out by default and reversible in 1 click
    const flangeSheet = createBlankDocument('FlangeSheet', 'mm');
    addRect(flangeSheet, 0, 0, 500, 300);
    addCircle(flangeSheet, 120, 150, 50);
    addCircle(flangeSheet, 120, 150, 20);
    addText(flangeSheet, 120, 80, 'Pos F1 - 304L 6mm - 2 stk');
    addCircle(flangeSheet, 350, 150, 50);
    addCircle(flangeSheet, 350, 150, 20);
    addText(flangeSheet, 350, 80, 'Pos F2 - 304L 6mm - 4 stk');
    const flangeRes = analyzeSplitParts(flangeSheet, profile);
    expect(flangeRes.frames.length).toBe(1);
    expect(flangeRes.frames[0].ignored).toBe(true);
    expect(flangeRes.parts.length).toBe(2);
    const flangeIncluded = analyzeSplitParts(flangeSheet, profile, {
      overrides: { frameIgnoreOverrides: { [flangeRes.frames[0].id]: false } },
    });
    expect(flangeIncluded.frames[0].ignored).toBe(false);
  });

  it('keeps concentric circular part nested inside a ring cutout as a separate part with its own label', () => {
    const doc = createBlankDocument('ConcentricRingNest', 'mm');
    // Outer ring R=100 with R=60 cutout (60% of span -> large ring cutout, NOT a countersink!)
    addCircle(doc, 0, 0, 100);
    addCircle(doc, 0, 0, 60);
    addText(doc, 0, 78, 'Pos 1 - S235 8mm');
    // Concentric circular disc R=30 nested inside the cutout
    addCircle(doc, 0, 0, 30);
    addText(doc, 0, 0, 'Pos 2 - S235 8mm');

    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);

    expect(analysis.parts.length).toBe(2);
    const byName = new Map(analysis.parts.map((p) => [p.parsed.partName, p]));
    expect(byName.get('1')?.width).toBeCloseTo(200, 1);
    expect(byName.get('2')?.width).toBeCloseTo(60, 1);
  });

  it('guards 257-part cleanup pre-truncation, empty property targets, Material free-field precedence, stale SplitPart keys, and BOM filename overrides', () => {
    // 1. 257 parts under move-to-property MUST be blocked BEFORE deleting any of the 257 texts!
    const bigDoc = createBlankDocument('Parts257', 'mm');
    for (let i = 0; i < 257; i++) {
      const col = i % 20;
      const row = Math.floor(i / 20);
      addRect(bigDoc, col * 60, row * 60, 30, 30);
      addText(bigDoc, col * 60 + 2, row * 60 + 12, `P${i + 1}`);
    }
    const p257 = createDefaultSplitProfile();
    p257.textAction = 'move-to-property';
    const a257 = analyzeSplitParts(bigDoc, p257);
    expect(a257.parts.length).toBe(257);
    const c257 = applySplitTextCleanupToDocument(bigDoc, a257, p257);
    expect(c257.blockedByPropertyLimit).toBe(true);
    expect(c257.affectedTextCount).toBe(0);
    expect(c257.doc.entities.filter((e) => e.type === 'text').length).toBe(257);

    // 2. Empty destination property (freeFieldName="" & writeStructuredProperties=false) MUST NOT delete text!
    const emptyTargetDoc = createBlankDocument('EmptyTarget', 'mm');
    addRect(emptyTargetDoc, 0, 0, 100, 50);
    addText(emptyTargetDoc, 10, -15, 'Pos 1 - S235 5mm - 2 stk');
    const emptyTargetProf = createDefaultSplitProfile();
    emptyTargetProf.textAction = 'move-to-property';
    emptyTargetProf.freeFieldName = '';
    emptyTargetProf.writeStructuredProperties = false;
    const aEmpty = analyzeSplitParts(emptyTargetDoc, emptyTargetProf);
    const cEmpty = applySplitTextCleanupToDocument(emptyTargetDoc, aEmpty, emptyTargetProf);
    expect(cEmpty.affectedTextCount).toBe(0);
    expect(cEmpty.doc.entities.filter((e) => e.type === 'text').length).toBe(1);

    // 3. Naming freeFieldName="Material" with writeStructuredProperties=true keeps user's free field value AND preserves archived SplitPart_NN keys!
    emptyTargetDoc.customProperties = { SplitPart_01: 'OldPart1', SplitPart_02: 'OldPart2', Project: 'KeepMe' };
    const matFreeProf = createDefaultSplitProfile();
    matFreeProf.freeFieldName = 'Material';
    matFreeProf.freeFieldTemplate = '{raw}';
    matFreeProf.writeStructuredProperties = true;
    const rMat = resolveSplitPartsForExport(emptyTargetDoc, aEmpty, matFreeProf);
    expect(rMat[0].customProperties.Material).toBe('Pos 1 - S235 5mm - 2 stk');
    const cSingle = applySplitTextCleanupToDocument(emptyTargetDoc, aEmpty, matFreeProf);
    expect(cSingle.doc.customProperties?.Project).toBe('KeepMe');
    expect(cSingle.doc.customProperties?.SplitPart_01).toBe('OldPart1');
    expect(cSingle.doc.customProperties?.SplitPart_02).toBe('OldPart2');
    expect(cSingle.doc.customProperties?.SplitPart_03).toContain('S235');

    // 4. buildSplitBomAndManifest honors actual disk filenames after folder auto-rename
    const batch = buildSplitPartsExportBatch(emptyTargetDoc, aEmpty, matFreeProf, undefined, { skipZip: true });
    const sidecars = buildSplitBomAndManifest(emptyTargetDoc, matFreeProf, batch.artifacts, rMat, ['Pos1_2.dxf']);
    expect(sidecars.bomCsv?.content).toContain('Pos1_2.dxf');
    expect(sidecars.manifestJson?.content).toContain('"fileName": "Pos1_2.dxf"');
  });

  it('excludes excluded layers in by-block exports, isolates attDefs/nested attributes cleanly, and attaches aluminium tempers like H111 to material', () => {
    // 1. by-block excluded layer omitted from exported block geometry AND origin alignment
    const doc = createBlankDocument('ByBlockExcl', 'mm');
    doc.blocks['INNER_ATTR'] = {
      name: 'INNER_ATTR',
      basePoint: { x: 0, y: 0 },
      attDefs: [
        { tag: 'QTY', prompt: 'Qty', defaultValue: '6 stk', position: { x: 0, y: 0 }, height: 5, rotation: 0 },
      ],
      entities: [],
    };
    doc.blocks['PART_BLK'] = {
      name: 'PART_BLK',
      basePoint: { x: 0, y: 0 },
      attDefs: [
        { tag: 'NOTE', prompt: 'Note', defaultValue: 'DEFAULT_ATTR', position: { x: 0, y: 0 }, height: 5, rotation: 0 },
      ],
      entities: [
        {
          ...makeBaseProps(doc),
          id: createId(),
          layer: 'CUT',
          type: 'polyline',
          closed: true,
          vertices: [
            { x: 50, y: 40 },
            { x: 150, y: 40 },
            { x: 150, y: 90 },
            { x: 50, y: 90 },
          ],
        },
        {
          ...makeBaseProps(doc),
          id: createId(),
          layer: 'JIG',
          type: 'polyline',
          closed: true,
          vertices: [
            { x: 0, y: 0 },
            { x: 200, y: 0 },
            { x: 200, y: 200 },
            { x: 0, y: 200 },
          ],
        },
        // Real TEXT inside block whose text matches an outer attribute -> must NOT be dropped when includeBlockAttributes=false!
        {
          ...makeBaseProps(doc),
          id: createId(),
          layer: '0',
          type: 'text',
          position: { x: 60, y: 60 },
          text: 'S355',
          height: 5,
          rotation: 0,
          align: 'left',
        },
        // Nested INSERT with attribute QTY: 6 stk
        {
          ...makeBaseProps(doc),
          id: createId(),
          layer: '0',
          type: 'insert',
          blockName: 'INNER_ATTR',
          position: { x: 0, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
          attributes: { QTY: '6 stk' },
        },
      ],
    };
    doc.entities.push({
      ...makeBaseProps(doc),
      id: createId(),
      layer: '0',
      type: 'insert',
      blockName: 'PART_BLK',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      attributes: { MAT: 'S355' },
    });

    const prof = createDefaultSplitProfile();
    prof.detectionMode = 'by-block';
    prof.excludedLayers = ['JIG'];
    prof.includeBlockAttributes = false;
    prof.textAction = 'move-to-property';
    prof.originMode = 'origin-bottom-left';

    const analysis = analyzeSplitParts(doc, prof);
    expect(analysis.parts.length).toBe(1);
    // Real block TEXT "S355" survives, while nested QTY="6 stk" and attDef default "DEFAULT_ATTR" are excluded!
    expect(analysis.parts[0].parsed.material).toBe('S355');
    expect(analysis.parts[0].parsed.quantity).toBe(1);
    expect(analysis.parts[0].parsed.rawCombined).not.toContain('DEFAULT_ATTR');

    const resolved = resolveSplitPartsForExport(doc, analysis, prof);
    const outDoc = buildSplitPartDocument(doc, resolved[0], prof);
    // Excluded JIG layer MUST NOT exist inside exported block definition, and CUT contour shifts cleanly to (0, 0)!
    expect(outDoc.blocks['PART_BLK'].entities.some((e) => e.layer === 'JIG')).toBe(false);
    const outBb = entityBBox(outDoc.entities[0], outDoc);
    expect(outBb.minX).toBeCloseTo(0, 2);
    expect(outBb.minY).toBeCloseTo(0, 2);
    expect(outBb.maxX).toBeCloseTo(100, 2);
    expect(outBb.maxY).toBeCloseTo(50, 2);

    // When includeBlockAttributes=true, attributes are NOT duplicated in rawCombined
    const profWithAttrs = createDefaultSplitProfile();
    profWithAttrs.detectionMode = 'by-block';
    profWithAttrs.excludedLayers = ['JIG'];
    profWithAttrs.includeBlockAttributes = true;
    const analysisWithAttrs = analyzeSplitParts(doc, profWithAttrs);
    expect(analysisWithAttrs.parts[0].parsed.quantity).toBe(6);
    const defaultCount = (analysisWithAttrs.parts[0].parsed.rawCombined.match(/DEFAULT_ATTR/g) ?? []).length;
    expect(defaultCount).toBe(1);

    // 2. Aluminium temper "Alu 5754 H111" attaches to material and never leaks H111 into partName!
    const temperStub = [
      {
        id: 't-alu',
        sourceEntityId: 't-alu',
        kind: 'text' as const,
        layer: '0',
        rawText: 'Antal: 12 stk Alu 5754 H111 2,0 mm',
        cleanText: 'Antal: 12 stk Alu 5754 H111 2,0 mm',
        bbox: { minX: 0, minY: 0, maxX: 10, maxY: 5 },
        anchor: { x: 5, y: 2.5 },
        assignedPartId: 'p1',
        distanceToPart: 1,
        matchReason: 'nearest' as const,
      },
    ];
    const parsedAlu = parsePartMetadataFromTexts(temperStub, createDefaultSplitProfile(), 1);
    expect(parsedAlu.material).toBe('Alu 5754 H111');
    expect(parsedAlu.thickness).toBe('2.0mm');
    expect(parsedAlu.quantity).toBe(12);
    expect(parsedAlu.partName).toBe('Part_01');
  });

  // =========================================================================
  // Round 4 Regression Suite
  // =========================================================================

  it('never silently drops a plate with 2 cutouts each holding a nested blank, surfaces unlabelled sparse sheet frames, preserves multi-pass cleanup metadata, skips empty excluded blocks, and blocks polynomial/optional ReDoS', () => {
    const profile = createDefaultSplitProfile();

    // 1. Sol P0: 200x100 plate with two 50x50 cutouts, EACH holding a 20x20 nested blank -> outer 200x100 plate MUST be preserved by default!
    const twoNestedDoc = createBlankDocument('PlateTwoNestedBlanks', 'mm');
    addRect(twoNestedDoc, 0, 0, 200, 100);
    addRect(twoNestedDoc, 20, 25, 50, 50);
    addRect(twoNestedDoc, 35, 40, 20, 20);
    addRect(twoNestedDoc, 130, 25, 50, 50);
    addRect(twoNestedDoc, 145, 40, 20, 20);
    const twoNestedRes = analyzeSplitParts(twoNestedDoc, profile);
    expect(twoNestedRes.frames.filter((f) => f.ignored).length).toBe(0);
    expect(twoNestedRes.parts.some((p) => Math.abs(p.width - 200) < 1 && Math.abs(p.height - 100) < 1)).toBe(true);
    expect(twoNestedRes.parts.length).toBe(3); // outer plate (with 2 cutouts) + 2 nested 20x20 blanks!

    // 2. Opus P2-2: Unlabelled A3 sheet border on layer 0 around 2 plain unlabelled 100x60 blanks -> surfaces opt-in chip (zero dead end)
    const unlabelledSheet = createBlankDocument('UnlabelledA3', 'mm');
    addRect(unlabelledSheet, 0, 0, 420, 297);
    addRect(unlabelledSheet, 30, 50, 100, 60);
    addRect(unlabelledSheet, 200, 50, 100, 60);
    const unlabelledRes = analyzeSplitParts(unlabelledSheet, profile);
    expect(unlabelledRes.frames.length).toBe(1);
    expect(unlabelledRes.frames[0].autoSuggested).toBe(true);
    expect(unlabelledRes.frames[0].ignored).toBe(false);

    // 3. Sol P1-2: Multi-pass partial cleanup on a 3-part sheet MUST preserve Pass 1 SplitPart_01 & SplitPart_02 when Pass 2 cleans Part 3!
    const multiDoc = createBlankDocument('ThreePartsMultiPass', 'mm');
    addRect(multiDoc, 0, 0, 60, 40);
    addText(multiDoc, 5, -12, 'Pos 1 - S235 5mm - 2 stk');
    addRect(multiDoc, 120, 0, 60, 40);
    addText(multiDoc, 125, -12, 'Pos 2 - 304L 3mm - 4 stk');
    addRect(multiDoc, 240, 0, 60, 40);
    addText(multiDoc, 245, -12, 'Pos 3 - Alu 5754 2mm - 6 stk');

    const aMulti = analyzeSplitParts(multiDoc, profile);
    expect(aMulti.parts.length).toBe(3);
    // Pass 1: clean parts 1 & 2 (part 3 disabled)
    const pass1 = applySplitTextCleanupToDocument(multiDoc, aMulti, profile, {
      [aMulti.parts[2].id]: { enabled: false },
    });
    expect(pass1.affectedTextCount).toBe(2);
    expect(pass1.doc.customProperties?.SplitPart_01).toContain('S235');
    expect(pass1.doc.customProperties?.SplitPart_02).toContain('304L');

    // Pass 2: re-analyze cleaned doc, enable ONLY part 3 and clean -> SplitPart_01 & SplitPart_02 MUST survive alongside SplitPart_03!
    const aMulti2 = analyzeSplitParts(pass1.doc, profile);
    const pass2 = applySplitTextCleanupToDocument(pass1.doc, aMulti2, profile, {
      [aMulti2.parts[0].id]: { enabled: false },
      [aMulti2.parts[1].id]: { enabled: false },
      [aMulti2.parts[2].id]: { enabled: true },
    });
    expect(pass2.affectedTextCount).toBe(1);
    expect(pass2.doc.customProperties?.SplitPart_01).toContain('S235');
    expect(pass2.doc.customProperties?.SplitPart_02).toContain('304L');
    expect(pass2.doc.customProperties?.SplitPart_03).toContain('Alu 5754');

    // 4. Sol P2: by-block skips blocks with 0 remaining geometry after layer exclusion (no empty INSERT exports!)
    const emptyBlkDoc = createBlankDocument('AllExcludedBlock', 'mm');
    emptyBlkDoc.blocks['ONLY_JIG'] = {
      name: 'ONLY_JIG',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...makeBaseProps(emptyBlkDoc),
          id: createId(),
          layer: 'JIG',
          type: 'polyline',
          closed: true,
          vertices: [
            { x: 0, y: 0 },
            { x: 50, y: 0 },
            { x: 50, y: 50 },
            { x: 0, y: 50 },
          ],
        },
      ],
    };
    emptyBlkDoc.entities.push({
      ...makeBaseProps(emptyBlkDoc),
      id: createId(),
      layer: '0',
      type: 'insert',
      blockName: 'ONLY_JIG',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    });
    const exclBlkProf = createDefaultSplitProfile();
    exclBlkProf.detectionMode = 'by-block';
    exclBlkProf.excludedLayers = ['JIG'];
    expect(analyzeSplitParts(emptyBlkDoc, exclBlkProf).parts.length).toBe(0);

    // 5. Opus P2-1 + Neon P2-2: Polynomial & optional-quantifier ReDoS patterns rejected, while all 4 UI placeholders pass!
    expect(compileSafeUserRegex('\\d*\\d*\\d*\\d*!').regex).toBeNull();
    expect(compileSafeUserRegex('[\\s\\S]*[\\s\\S]*[\\s\\S]*[\\s\\S]*!').regex).toBeNull();
    expect(compileSafeUserRegex(`${'a?'.repeat(35)}${'a'.repeat(35)}`).regex).toBeNull();
    for (const placeholder of [
      'Pos\\s*(\\d+)',
      '(S235|304L?|Alu\\s*\\d+)',
      '(\\d+(?:[.,]\\d+)?\\s*mm)',
      '(\\d+)\\s*(?:stk|x|pcs)',
    ]) {
      const compiled = compileSafeUserRegex(placeholder);
      expect(compiled.error).toBeNull();
      expect(compiled.regex).not.toBeNull();
    }
  });

  // =========================================================================
  // Round 5 Regression Suite
  // =========================================================================

  it('keeps offset-cutout plates & thin gaskets intact, preserves cross-session/scoped SplitPart_NN summaries, blocks cubic ReDoS, filters nested excluded blocks, and suggests frames for small A3 blanks', () => {
    const profile = createDefaultSplitProfile();

    // 1. Sol P1-1: 220x120 plate with offset 202x97 cutout containing 2 blanks -> plate outline MUST stay kept by default!
    const offsetPlate = createBlankDocument('OffsetCutoutPlate', 'mm');
    addRect(offsetPlate, 0, 0, 220, 120);
    addRect(offsetPlate, 12, 18, 202, 97); // offset cutout (margins: L=12, R=6, B=18, T=5)
    addRect(offsetPlate, 30, 35, 50, 40);
    addRect(offsetPlate, 110, 35, 50, 40);
    const offsetRes = analyzeSplitParts(offsetPlate, profile);
    expect(offsetRes.frames.filter((f) => f.ignored).length).toBe(0);
    expect(offsetRes.parts.some((p) => Math.abs(p.width - 220) < 1 && Math.abs(p.height - 120) < 1)).toBe(true);

    // 1b. Opus P2-b: Thin symmetric 200x120 gasket (180x100 cutout, ratio=0.75 < 0.85) with 2 nested blanks -> kept by default!
    const gasketDoc = createBlankDocument('ThinGasket', 'mm');
    addRect(gasketDoc, 0, 0, 200, 120);
    addRect(gasketDoc, 10, 10, 180, 100);
    addRect(gasketDoc, 30, 30, 50, 40);
    addRect(gasketDoc, 110, 30, 50, 40);
    const gasketRes = analyzeSplitParts(gasketDoc, profile);
    expect(gasketRes.frames.filter((f) => f.ignored).length).toBe(0);
    expect(gasketRes.parts.some((p) => Math.abs(p.width - 200) < 1 && Math.abs(p.height - 120) < 1)).toBe(true);

    // 2. Sol P1-2 + Opus P2-a + Neon P2-1: Cross-session Pass 2 cleanup (both full-doc AND selection-scoped!) MUST preserve SplitPart_01!
    const twoPartDoc = createBlankDocument('CrossSessionCleanup', 'mm');
    const r1 = addRect(twoPartDoc, 0, 0, 60, 40);
    addText(twoPartDoc, 5, -12, 'Pos 1 - S235 5mm - 2 stk');
    const r2 = addRect(twoPartDoc, 120, 0, 60, 40);
    addText(twoPartDoc, 125, -12, 'Pos 2 - 304L 3mm - 4 stk');

    const a1 = analyzeSplitParts(twoPartDoc, profile);
    // Pass 1: clean ONLY Part 1
    const p1Clean = applySplitTextCleanupToDocument(twoPartDoc, a1, profile, {
      [a1.parts[1].id]: { enabled: false },
    });
    expect(p1Clean.doc.customProperties?.SplitPart_01).toContain('S235');

    // Pass 2A (reopened dialog, BOTH parts enabled, Part 1 has 0 remaining text): SplitPart_01 MUST NOT be overwritten with "Part_01 · 1x"!
    const a2Full = analyzeSplitParts(p1Clean.doc, profile);
    const p2Full = applySplitTextCleanupToDocument(p1Clean.doc, a2Full, profile);
    expect(p2Full.doc.customProperties?.SplitPart_01).toContain('S235');
    expect(p2Full.doc.customProperties?.SplitPart_02).toContain('304L');

    // Pass 2B (selection-scoped to ONLY Part 2, so analysis has 1 part): SplitPart_01 MUST survive AND Part 2 gets SplitPart_02!
    const a2Scoped = analyzeSplitParts(p1Clean.doc, profile, { entityIds: [r2] });
    expect(a2Scoped.parts.length).toBe(1);
    const p2Scoped = applySplitTextCleanupToDocument(p1Clean.doc, a2Scoped, profile);
    expect(p2Scoped.doc.customProperties?.SplitPart_01).toContain('S235');
    expect(p2Scoped.doc.customProperties?.SplitPart_02).toContain('304L');
    void r1;

    // 3. Opus P1: All 4 cubic/polynomial overlapping-quantifier ReDoS patterns rejected cleanly
    for (const evil of [
      '\\d*[0-9]*\\d*x',
      '\\d+\\w*\\d+x',
      '\\d{0,170}\\d{0,170}\\d{0,170}x',
      '.{0,200}.{0,200}.{0,200}x',
    ]) {
      const res = compileSafeUserRegex(evil);
      expect(res.regex).toBeNull();
      expect(res.error).toBeTruthy();
    }

    // 4. Sol P2-1: Nested INSERT on excluded layer JIG whose inner geometry is on CUT -> 0 parts in by-block mode (no empty INSERT!)
    const nestedExclDoc = createBlankDocument('NestedExcludedBlock', 'mm');
    nestedExclDoc.blocks['CHILD_CUT'] = {
      name: 'CHILD_CUT',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...makeBaseProps(nestedExclDoc),
          id: createId(),
          layer: 'CUT',
          type: 'polyline',
          closed: true,
          vertices: [
            { x: 0, y: 0 },
            { x: 40, y: 0 },
            { x: 40, y: 40 },
            { x: 0, y: 40 },
          ],
        },
      ],
    };
    nestedExclDoc.blocks['PARENT_BLK'] = {
      name: 'PARENT_BLK',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...makeBaseProps(nestedExclDoc),
          id: createId(),
          layer: 'JIG',
          type: 'insert',
          blockName: 'CHILD_CUT',
          position: { x: 0, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
        },
      ],
    };
    nestedExclDoc.entities.push({
      ...makeBaseProps(nestedExclDoc),
      id: createId(),
      layer: '0',
      type: 'insert',
      blockName: 'PARENT_BLK',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    });
    const nestedExclProf = createDefaultSplitProfile();
    nestedExclProf.detectionMode = 'by-block';
    nestedExclProf.excludedLayers = ['JIG'];
    expect(analyzeSplitParts(nestedExclDoc, nestedExclProf).parts.length).toBe(0);

    // 5. Sol P2-3 + Neon P2-2: A3 outline with two small plain unlabelled 45x45 blanks surfaces opt-in sparse-layout frame
    const smallBlanksA3 = createBlankDocument('SmallUnlabelledA3', 'mm');
    addRect(smallBlanksA3, 0, 0, 420, 297);
    addRect(smallBlanksA3, 40, 60, 45, 45);
    addRect(smallBlanksA3, 160, 60, 45, 45);
    const smallA3Res = analyzeSplitParts(smallBlanksA3, profile);
    expect(smallA3Res.frames.length).toBe(1);
    expect(smallA3Res.frames[0].autoSuggested).toBe(true);
    expect(smallA3Res.frames[0].ignored).toBe(false);
    expect(smallA3Res.frames[0].reasonCode).toBe('sparse-layout');
  });

  // =========================================================================
  // Round 6 Regression Suite
  // =========================================================================

  it('protects thin gaskets & triple wrappers, prevents multi-part scoped cleanup overwrites & neighbour label theft, preserves dynamic block visibilityStates, and eliminates cubic ReDoS while allowing Pos\\s*[:=]?\\s*(\\w+)', () => {
    const profile = createDefaultSplitProfile();

    // 1. Sol P1-2 + Neon P2-2: Thin 200x120 gasket (190x110 cutout) AND triple-nested offset wrapper stay kept by default!
    const thinGasket = createBlankDocument('UltraThinGasket', 'mm');
    addRect(thinGasket, 0, 0, 200, 120);
    addRect(thinGasket, 5, 5, 190, 110);
    addRect(thinGasket, 25, 25, 40, 30);
    addRect(thinGasket, 110, 25, 40, 30);
    const tgRes = analyzeSplitParts(thinGasket, profile);
    expect(tgRes.frames.filter((f) => f.ignored).length).toBe(0);
    expect(tgRes.parts.some((p) => Math.abs(p.width - 200) < 1 && Math.abs(p.height - 120) < 1)).toBe(true);

    const tripleDoc = createBlankDocument('TripleNestedGaskets', 'mm');
    addRect(tripleDoc, -20, -10, 250, 150);
    addRect(tripleDoc, 0, 0, 200, 120);
    addRect(tripleDoc, 5, 5, 190, 110);
    addRect(tripleDoc, 25, 25, 40, 30);
    addRect(tripleDoc, 110, 25, 40, 30);
    const triRes = analyzeSplitParts(tripleDoc, profile);
    expect(triRes.frames.filter((f) => f.ignored).length).toBe(0);

    // 2. Opus P1-A + Opus P1-B + Sol P1-1: 4-part sheet at 120mm pitch ->
    //    Pass 1 cleans Parts 1-2, Pass 2 selection-scoped to Parts 3-4 (+ their labels):
    //    - NEVER steals or deletes unselected Part 2's label (tested on a fresh copy too!)
    //    - Allocates SplitPart_03 & SplitPart_04 without overwriting SplitPart_01 & SplitPart_02!
    const sheet4 = createBlankDocument('FourPartSheet', 'mm');
    const pIds: string[] = [];
    const tIds: string[] = [];
    const specs = [
      'Pos 1 - S235 5mm - 2 stk',
      'Pos 2 - 304L 3mm - 4 stk',
      'Pos 3 - Alu 5754 2mm - 6 stk',
      'Pos 4 - S355 8mm - 1 stk',
    ];
    for (let i = 0; i < 4; i++) {
      pIds.push(addRect(sheet4, i * 120, 0, 60, 40));
      tIds.push(addText(sheet4, i * 120 + 2, -14, specs[i]));
    }

    // 2a. Neighbour protection: selecting ONLY Parts 3 & 4 + their labels must NOT steal unselected Part 2's label!
    const scoped34Only = analyzeSplitParts(sheet4, profile, {
      entityIds: [pIds[2], pIds[3], tIds[2], tIds[3]],
    });
    expect(scoped34Only.parts.length).toBe(2);
    expect(scoped34Only.parts.every((p) => !p.parsed.rawCombined.includes('304L'))).toBe(true);
    const cleaned34 = applySplitTextCleanupToDocument(sheet4, scoped34Only, profile);
    expect(cleaned34.doc.entities.some((e) => e.id === tIds[1])).toBe(true); // Part 2's label survived!

    // 2b. Multi-part selection-scoped Pass 2 preserves Pass 1 SplitPart_01 & SplitPart_02!
    const full4 = analyzeSplitParts(sheet4, profile);
    const pass1Of4 = applySplitTextCleanupToDocument(sheet4, full4, profile, {
      [full4.parts[2].id]: { enabled: false },
      [full4.parts[3].id]: { enabled: false },
    });
    expect(pass1Of4.doc.customProperties?.SplitPart_01).toContain('S235');
    expect(pass1Of4.doc.customProperties?.SplitPart_02).toContain('304L');

    const scopedPass2 = analyzeSplitParts(pass1Of4.doc, profile, {
      entityIds: [pIds[2], pIds[3], tIds[2], tIds[3]],
    });
    const pass2Of4 = applySplitTextCleanupToDocument(pass1Of4.doc, scopedPass2, profile);
    expect(pass2Of4.doc.customProperties?.SplitPart_01).toContain('S235');
    expect(pass2Of4.doc.customProperties?.SplitPart_02).toContain('304L');
    expect(pass2Of4.doc.customProperties?.SplitPart_03).toContain('Alu 5754');
    expect(pass2Of4.doc.customProperties?.SplitPart_04).toContain('S355');

    // 2c. Two successive single-part selection-scoped passes preserve BOTH parts!
    const sc1 = analyzeSplitParts(sheet4, profile, { entityIds: [pIds[0], tIds[0]] });
    const scClean1 = applySplitTextCleanupToDocument(sheet4, sc1, profile);
    const sc2 = analyzeSplitParts(scClean1.doc, profile, { entityIds: [pIds[1], tIds[1]] });
    const scClean2 = applySplitTextCleanupToDocument(scClean1.doc, sc2, profile);
    expect(scClean2.doc.customProperties?.SplitPart_01).toContain('S235');
    expect(scClean2.doc.customProperties?.SplitPart_02).toContain('304L');

    // 3. Sol P1-3: Dynamic block visibilityStates keep the ACTIVE 40x40 variant (NOT inactive 70x70!) when index 0 is on excluded JIG layer,
    //    AND nested INSERT on excluded JIG returns 0 parts in DEFAULT mode too!
    const dynDoc = createBlankDocument('DynVisBlock', 'mm');
    dynDoc.blocks['DYN_PART'] = {
      name: 'DYN_PART',
      basePoint: { x: 0, y: 0 },
      dynamicParams: [
        {
          id: 'vis1',
          kind: 'visibility',
          name: 'Variant',
          position: { x: 0, y: 0 },
          states: {
            Small: [0, 1],
            Large: [0, 2],
          },
        },
      ],
      entities: [
        // idx 0: excluded JIG rectangle
        {
          ...makeBaseProps(dynDoc),
          id: createId(),
          layer: 'JIG',
          type: 'polyline',
          closed: true,
          vertices: [
            { x: -10, y: -10 },
            { x: 100, y: -10 },
            { x: 100, y: 100 },
            { x: -10, y: 100 },
          ],
        },
        // idx 1: active Small 40x40 variant
        {
          ...makeBaseProps(dynDoc),
          id: createId(),
          layer: 'CUT',
          type: 'polyline',
          closed: true,
          vertices: [
            { x: 0, y: 0 },
            { x: 40, y: 0 },
            { x: 40, y: 40 },
            { x: 0, y: 40 },
          ],
        },
        // idx 2: inactive Large 70x70 variant
        {
          ...makeBaseProps(dynDoc),
          id: createId(),
          layer: 'CUT',
          type: 'polyline',
          closed: true,
          vertices: [
            { x: 0, y: 0 },
            { x: 70, y: 0 },
            { x: 70, y: 70 },
            { x: 0, y: 70 },
          ],
        },
      ],
    };
    dynDoc.entities.push({
      ...makeBaseProps(dynDoc),
      id: createId(),
      layer: '0',
      type: 'insert',
      blockName: 'DYN_PART',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      dynamicValues: { visibilityState: 'Small' },
    });

    for (const mode of ['contours-and-proximity', 'by-block'] as const) {
      const pDyn = createDefaultSplitProfile();
      pDyn.detectionMode = mode;
      pDyn.excludedLayers = ['JIG'];
      const aDyn = analyzeSplitParts(dynDoc, pDyn);
      expect(aDyn.parts.length).toBe(1);
      expect(aDyn.parts[0].width).toBeCloseTo(40, 1);
      expect(aDyn.parts[0].height).toBeCloseTo(40, 1);
      const rDyn = resolveSplitPartsForExport(dynDoc, aDyn, pDyn);
      const outDyn = buildSplitPartDocument(dynDoc, rDyn[0], pDyn);
      const outBb = entityBBox(outDyn.entities[0], outDyn);
      expect(outBb.maxX - outBb.minX).toBeCloseTo(40, 1);
      expect(outBb.maxY - outBb.minY).toBeCloseTo(40, 1);
    }

    // Default mode (contours-and-proximity) with nested INSERT on excluded layer JIG -> 0 parts (no empty INSERT!)
    const nestedDefDoc = createBlankDocument('NestedExcludedDefault', 'mm');
    nestedDefDoc.blocks['C_CUT'] = {
      name: 'C_CUT',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...makeBaseProps(nestedDefDoc),
          id: createId(),
          layer: 'CUT',
          type: 'polyline',
          closed: true,
          vertices: [
            { x: 0, y: 0 },
            { x: 40, y: 0 },
            { x: 40, y: 40 },
            { x: 0, y: 40 },
          ],
        },
      ],
    };
    nestedDefDoc.blocks['P_BLK'] = {
      name: 'P_BLK',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...makeBaseProps(nestedDefDoc),
          id: createId(),
          layer: 'JIG',
          type: 'insert',
          blockName: 'C_CUT',
          position: { x: 0, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
        },
      ],
    };
    nestedDefDoc.entities.push({
      ...makeBaseProps(nestedDefDoc),
      id: createId(),
      layer: '0',
      type: 'insert',
      blockName: 'P_BLK',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    });
    const defExclProf = createDefaultSplitProfile();
    defExclProf.excludedLayers = ['JIG'];
    expect(analyzeSplitParts(nestedDefDoc, defExclProf).parts.length).toBe(0);

    // 4. Opus P2-1 + P2-2 + Neon P2-3: All cubic literal-separator bypasses blocked, while Pos\s*[:=]?\s*(\w+) compiles!
    for (const cubic of [
      '\\d+1\\d+1\\d+x',
      '\\d{1,64}1\\d{1,64}1\\d{1,64}x',
      '.{0,64}a.{0,64}a.{0,64}x',
      '.*a.*a.{1,64}x',
      '[a-z]+a[a-z]+a[a-z]+x',
      '.{0,64}..{0,64}..{0,64}x',
    ]) {
      expect(compileSafeUserRegex(cubic).regex).toBeNull();
    }
    const commonLabelRegex = compileSafeUserRegex('Pos\\s*[:=]?\\s*(\\w+)');
    expect(commonLabelRegex.error).toBeNull();
    expect(commonLabelRegex.regex?.exec('Pos: A12')?.[1]).toBe('A12');
  });

  // =========================================================================
  // Round 7 Regression Suite
  // =========================================================================

  it('never cascades BORDER auto-ignore into a CUT plate, blocks stacked-text neighbour theft, preserves extra properties in SplitPart_NN summaries, supports 1-click double-border opt-in when auto-ignore is off, and keeps noun-first labels inside enclosing frames', () => {
    const profile = createDefaultSplitProfile();

    // 1. Sol P1-1: Explicit BORDER (220x140) wrapping a CUT plate (200x120) with two 40x40 cutouts ->
    //    peels ONLY the BORDER and PRESERVES the 200x120 CUT plate as 1 part with 2 holes!
    const borderPlate = createBlankDocument('BorderAroundCutPlate', 'mm');
    addRect(borderPlate, -10, -10, 220, 140, 'BORDER');
    addRect(borderPlate, 0, 0, 200, 120, 'CUT');
    addRect(borderPlate, 25, 40, 40, 40, 'CUT');
    addRect(borderPlate, 135, 40, 40, 40, 'CUT');
    const bpRes = analyzeSplitParts(borderPlate, profile);
    expect(bpRes.parts.length).toBe(1);
    expect(bpRes.parts[0].width).toBeCloseTo(200, 1);
    expect(bpRes.parts[0].height).toBeCloseTo(120, 1);
    expect(bpRes.parts[0].holeCount).toBe(2);

    // 2. Opus P1-1 + Sol P1-2: Vertically stacked neighbours -> selecting Part 3 + its stacked labels
    //    MUST NOT steal or delete unselected neighbour Part 2's label via Step 4 stacked propagation!
    const vertDoc = createBlankDocument('VerticalStackedNeighbours', 'mm');
    const p3Id = addRect(vertDoc, 0, 0, 60, 40);
    const p3Lbl1 = addText(vertDoc, 2, 46, 'Pos 3');
    const p3Lbl2 = addText(vertDoc, 2, 57, 'S235 5mm 2 stk');
    addRect(vertDoc, 0, 100, 60, 40); // unselected Part 2 above
    const p2Lbl = addText(vertDoc, 2, 70, 'Pos 2 - 304L 3mm - 4 stk');

    const vScoped = analyzeSplitParts(vertDoc, profile, {
      entityIds: [p3Id, p3Lbl1, p3Lbl2],
    });
    expect(vScoped.parts.length).toBe(1);
    expect(vScoped.parts[0].parsed.partName).toBe('3');
    expect(vScoped.parts[0].parsed.material).toBe('S235');
    expect(vScoped.parts[0].parsed.rawCombined).not.toContain('304L');
    const vCleaned = applySplitTextCleanupToDocument(vertDoc, vScoped, profile);
    expect(vCleaned.doc.entities.some((e) => e.id === p2Lbl)).toBe(true); // Part 2 label survived!

    // 3. Sol P1-3: Scoped indexed cleanup preserves extra configured properties (e.g. MachineNotes={raw})!
    const extraPropDoc = createBlankDocument('ExtraPropArchive', 'mm');
    const ePart = addRect(extraPropDoc, 0, 0, 100, 50);
    const eTxt = addText(extraPropDoc, 5, -14, 'Pos A, machine on jig R23');
    const extraProf = createDefaultSplitProfile();
    extraProf.freeFieldName = 'PartInfo';
    extraProf.freeFieldTemplate = '{part}';
    extraProf.extraProperties = [{ key: 'MachineNotes', value: '{raw}' }];
    const aExtra = analyzeSplitParts(extraPropDoc, extraProf, { entityIds: [ePart, eTxt] });
    const cExtra = applySplitTextCleanupToDocument(extraPropDoc, aExtra, extraProf);
    expect(cExtra.affectedTextCount).toBe(1);
    expect(cExtra.doc.customProperties?.SplitPart_01).toContain('MachineNotes=Pos A, machine on jig R23');

    // 4. Opus P2-1 + Sol P2-1: Manual double-border opt-in peels BOTH borders in 1 click even when ignoreEnclosingFrames=false!
    const dblManual = createBlankDocument('ManualDoubleBorderOff', 'mm');
    addRect(dblManual, 0, 0, 440, 240, '0');
    addRect(dblManual, 10, 10, 420, 220, '0');
    addRect(dblManual, 30, 40, 100, 80, '0');
    addCircle(dblManual, 80, 80, 10, '0');
    addRect(dblManual, 180, 40, 100, 80, '0');
    addCircle(dblManual, 230, 80, 10, '0');
    const offProf = createDefaultSplitProfile();
    offProf.ignoreEnclosingFrames = false;
    const dmInitial = analyzeSplitParts(dblManual, offProf);
    expect(dmInitial.frames.length).toBe(1);
    const dmOpted = analyzeSplitParts(dblManual, offProf, {
      overrides: { frameIgnoreOverrides: { [dmInitial.frames[0].id]: true } },
    });
    expect(dmOpted.frames.length).toBe(2);
    expect(dmOpted.frames.every((f) => f.ignored)).toBe(true);
    expect(dmOpted.parts.length).toBe(2);

    // 5. Neon P2: Noun-first selection of a part inside an enclosing sheet border STILL matches its adjacent label!
    const framedNoun = createBlankDocument('FramedNounFirst', 'mm');
    addRect(framedNoun, -50, -50, 500, 300, '0'); // unselected outer border on layer 0
    const fnPart = addRect(framedNoun, 40, 40, 100, 60, '0');
    addText(framedNoun, 45, 22, 'Pos 77 - S355 6mm - 3 stk'); // unselected label right under part
    const fnRes = analyzeSplitParts(framedNoun, profile, { entityIds: [fnPart] });
    expect(fnRes.parts.length).toBe(1);
    expect(fnRes.parts[0].parsed.partName).toBe('77');
    expect(fnRes.parts[0].parsed.material).toBe('S355');
  });

  // =========================================================================
  // Round 8 Regression Suite
  // =========================================================================

  it('handles mixed-layer double borders (BORDER/0 and 0/BORDER), isolates nested part selection from enclosing plate labels, chains 4-LINE borders in noun-first mode, preserves Material={raw} in SplitPart_NN, and blocks >16KB cleanup truncation', () => {
    const profile = createDefaultSplitProfile();

    // 1. Opus P1: Mixed-layer double borders (0/BORDER auto-peels both; BORDER/0 auto-peels BORDER and offers 1-click opt-in chip for inner 0!)
    const zeroOverBorder = createBlankDocument('ZeroOverBorder', 'mm');
    addRect(zeroOverBorder, -60, -60, 520, 320, '0');
    addRect(zeroOverBorder, -50, -50, 500, 300, 'BORDER');
    addRect(zeroOverBorder, 0, 0, 120, 100);
    addCircle(zeroOverBorder, 20, 20, 6);
    addText(zeroOverBorder, 10, -18, 'Plade_A S235 8mm 2 stk');
    addRect(zeroOverBorder, 200, 0, 120, 100);
    addCircle(zeroOverBorder, 260, 50, 15);
    addText(zeroOverBorder, 210, -18, 'Plade_B 304 4mm 6 stk');
    const zbRes = analyzeSplitParts(zeroOverBorder, profile);
    expect(zbRes.frames.length).toBe(2);
    expect(zbRes.frames.every((f) => f.ignored)).toBe(true);
    expect(zbRes.parts.length).toBe(2);

    const borderOverZero = createBlankDocument('BorderOverZero', 'mm');
    addRect(borderOverZero, -60, -60, 520, 320, 'BORDER');
    addRect(borderOverZero, -50, -50, 500, 300, '0');
    addRect(borderOverZero, 0, 0, 120, 100);
    addCircle(borderOverZero, 20, 20, 6);
    addText(borderOverZero, 10, -18, 'Plade_A S235 8mm 2 stk');
    addRect(borderOverZero, 200, 0, 120, 100);
    addCircle(borderOverZero, 260, 50, 15);
    addText(borderOverZero, 210, -18, 'Plade_B 304 4mm 6 stk');
    const bzRes = analyzeSplitParts(borderOverZero, profile);
    expect(bzRes.frames.length).toBe(2);
    expect(bzRes.frames.every((f) => f.ignored)).toBe(true);
    expect(bzRes.parts.length).toBe(2);
    const bzIncluded = analyzeSplitParts(borderOverZero, profile, {
      overrides: { frameIgnoreOverrides: { [bzRes.frames[1].id]: false } },
    });
    expect(bzIncluded.frames[1].ignored).toBe(false);

    // 2. Sol P1-1: Selecting ONLY a nested 40x40 part inside a 240x240 CUT plate's 80x80 cutout
    //    MUST NOT steal or delete the outer plate's `Pos O` label!
    const nestedCutDoc = createBlankDocument('NestedPartInCutPlate', 'mm');
    addRect(nestedCutDoc, 0, 0, 240, 240, 'CUT');
    addRect(nestedCutDoc, 80, 80, 80, 80, 'CUT');
    const outerLbl = addText(nestedCutDoc, 15, 25, 'Pos O - S235 8mm - 1 stk');
    const innerPartId = addRect(nestedCutDoc, 100, 100, 40, 40, 'CUT');
    addText(nestedCutDoc, 102, 86, 'Pos I - 304L 3mm - 2 stk');

    const nestedScoped = analyzeSplitParts(nestedCutDoc, profile, { entityIds: [innerPartId] });
    expect(nestedScoped.parts.length).toBe(1);
    expect(nestedScoped.parts[0].parsed.partName).toBe('I');
    expect(nestedScoped.parts[0].parsed.rawCombined).not.toContain('Pos O');
    const nestedCleaned = applySplitTextCleanupToDocument(nestedCutDoc, nestedScoped, profile);
    expect(nestedCleaned.doc.entities.some((e) => e.id === outerLbl)).toBe(true); // Outer plate label survived!

    // 3. Opus P2 + Sol P2: A sheet border drawn as 4 separate LINEs on layer 0 chains cleanly and does NOT block noun-first labels!
    const lineBorderDoc = createBlankDocument('FourLineBorderNounFirst', 'mm');
    const addLine = (x1: number, y1: number, x2: number, y2: number) =>
      lineBorderDoc.entities.push({
        ...makeBaseProps(lineBorderDoc),
        id: createId(),
        layer: '0',
        type: 'line',
        p1: { x: x1, y: y1 },
        p2: { x: x2, y: y2 },
      });
    addLine(0, 0, 500, 0);
    addLine(500, 0, 500, 300);
    addLine(500, 300, 0, 300);
    addLine(0, 300, 0, 0);
    const lbPart = addRect(lineBorderDoc, 40, 30, 100, 60);
    // Label sits 18mm below part (y=4..12) and only 4mm above the bottom border LINE (y=0)!
    addText(lineBorderDoc, 45, 4, 'Pos 77 - S355 6mm - 3 stk');
    const lbRes = analyzeSplitParts(lineBorderDoc, profile, { entityIds: [lbPart] });
    expect(lbRes.parts.length).toBe(1);
    expect(lbRes.parts[0].parsed.partName).toBe('77');

    // 4. Sol P1-2: Extra property mapped to `Material={raw}` is preserved in SplitPart_01, AND >16KB summary blocks cleanup before deleting text!
    const matRawDoc = createBlankDocument('ExtraMaterialRaw', 'mm');
    const mpId = addRect(matRawDoc, 0, 0, 100, 50);
    const mtId = addText(matRawDoc, 5, -14, 'Pos A, machine on jig R23');
    const matRawProf = createDefaultSplitProfile();
    matRawProf.freeFieldName = 'PartInfo';
    matRawProf.freeFieldTemplate = '{part}';
    matRawProf.extraProperties = [{ key: 'Material', value: '{raw}' }];
    const aMatRaw = analyzeSplitParts(matRawDoc, matRawProf, { entityIds: [mpId, mtId] });
    const cMatRaw = applySplitTextCleanupToDocument(matRawDoc, aMatRaw, matRawProf);
    expect(cMatRaw.affectedTextCount).toBe(1);
    expect(cMatRaw.doc.customProperties?.SplitPart_01).toContain('Material=Pos A, machine on jig R23');

    // >16KB summary guard refuses deletion rather than silently truncating!
    const hugeDoc = createBlankDocument('HugeSummary', 'mm');
    const hpId = addRect(hugeDoc, 0, 0, 100, 50);
    const htId = addText(hugeDoc, 5, -14, 'X'.repeat(CUSTOM_PROPERTY_MAX_VALUE_LEN + 50));
    const aHuge = analyzeSplitParts(hugeDoc, profile, { entityIds: [hpId, htId] });
    const cHuge = applySplitTextCleanupToDocument(hugeDoc, aHuge, profile);
    expect(cHuge.blockedByPropertyLimit).toBe(true);
    expect(cHuge.propertyLimitReason).toBe('length');
    expect(cHuge.affectedTextCount).toBe(0);
    expect(cHuge.doc.entities.some((e) => e.id === htId)).toBe(true);
  });

  it('Round 9: circular cutout polygon barrier, unscoped >16KB guard, PartSize={raw} override & manual single-child safety', () => {
    const profile = createDefaultSplitProfile();

    // 1. Opus + Sol P1: Circular cutout barrier uses exact polygon check so a plate label in the circle bbox corner is NOT stolen/deleted!
    const circDoc = createBlankDocument('CircularCutoutBarrier', 'mm');
    addRect(circDoc, 0, 0, 300, 200, 'CUT'); // Outer unselected plate
    addCircle(circDoc, 150, 100, 60, 'CUT'); // Circular cutout
    const innerPartId = addRect(circDoc, 125, 75, 50, 50, 'CUT');
    const ownLabelId = addText(circDoc, 132, 60, 'Pos 9 - OWN'); // inside circle (150,100) r=60
    const plateLabelId = addText(circDoc, 92, 44, 'Pos 5 - PLATE'); // inside circle bbox [90..210, 40..160] but OUTSIDE circle!
    const circRes = analyzeSplitParts(circDoc, profile, { entityIds: [innerPartId] });
    expect(circRes.parts.length).toBe(1);
    expect(circRes.parts[0].textIds).toEqual([ownLabelId]);
    expect(circRes.parts[0].textIds).not.toContain(plateLabelId);
    const circClean = applySplitTextCleanupToDocument(circDoc, circRes, profile);
    expect(circClean.affectedTextCount).toBe(1);
    expect(circClean.doc.entities.some((e) => e.id === ownLabelId)).toBe(false);
    expect(circClean.doc.entities.some((e) => e.id === plateLabelId)).toBe(true);

    // 2. Neon + Opus + Sol P1: Unscoped single-part >16KB property guard blocks cleanup BEFORE sanitizeCustomProperties truncates!
    const singleHugeDoc = createBlankDocument('SingleHugeUnscoped', 'mm');
    addRect(singleHugeDoc, 0, 0, 100, 50);
    const singleHugeTxtId = addText(singleHugeDoc, 5, -14, 'X'.repeat(CUSTOM_PROPERTY_MAX_VALUE_LEN + 50));
    const singleHugeRes = analyzeSplitParts(singleHugeDoc, profile);
    expect(singleHugeRes.parts.length).toBe(1);
    const singleHugeResolved = resolveSplitPartsForExport(singleHugeDoc, singleHugeRes, profile);
    expect(singleHugeResolved[0].propertyLimitViolation).toBe('length');
    const singleHugePreview = countSplitCleanupTargets(singleHugeDoc, singleHugeResolved, false);
    expect(singleHugePreview.blockedByPropertyLimit).toBe(true);
    expect(singleHugePreview.propertyLimitReason).toBe('length');
    expect(singleHugePreview.affectedTextCount).toBe(0);
    const singleHugeClean = applySplitTextCleanupToDocument(singleHugeDoc, singleHugeRes, profile);
    expect(singleHugeClean.blockedByPropertyLimit).toBe(true);
    expect(singleHugeClean.propertyLimitReason).toBe('length');
    expect(singleHugeClean.affectedTextCount).toBe(0);
    expect(singleHugeClean.doc.entities.some((e) => e.id === singleHugeTxtId)).toBe(true);

    // 3. Sol P1: Extra property overriding `PartSize={raw}` is preserved in SplitPart_01 summary (not silently dropped)!
    const sizeRawDoc = createBlankDocument('ExtraPartSizeRaw', 'mm');
    const spId = addRect(sizeRawDoc, 0, 0, 100, 50);
    const stId = addText(sizeRawDoc, 5, -14, 'Pos A, machine on jig R23');
    const sizeRawProf = createDefaultSplitProfile();
    sizeRawProf.freeFieldName = 'PartInfo';
    sizeRawProf.freeFieldTemplate = '{part}';
    sizeRawProf.extraProperties = [{ key: 'PartSize', value: '{raw}' }];
    const aSizeRaw = analyzeSplitParts(sizeRawDoc, sizeRawProf, { entityIds: [spId, stId] });
    const cSizeRaw = applySplitTextCleanupToDocument(sizeRawDoc, aSizeRaw, sizeRawProf);
    expect(cSizeRaw.affectedTextCount).toBe(1);
    expect(cSizeRaw.doc.customProperties?.SplitPart_01).toContain('PartSize=Pos A, machine on jig R23');

    // 4. Opus P2: Manually ignoring a single-child non-frame wrapper does NOT inherit-peel an inner CUT plate with cutouts!
    const manualDoc = createBlankDocument('ManualSingleChild', 'mm');
    const outerWrapId = addRect(manualDoc, 0, 0, 260, 180, 'CUT');
    const innerPlateId = addRect(manualDoc, 30, 30, 200, 120, 'CUT');
    addRect(manualDoc, 50, 50, 40, 40, 'CUT');
    addRect(manualDoc, 130, 50, 40, 40, 'CUT');
    const manualRes = analyzeSplitParts(manualDoc, profile, {
      overrides: { frameIgnoreOverrides: { [`frame-${outerWrapId}`]: true } },
    });
    expect(manualRes.parts.length).toBe(1);
    expect(manualRes.parts[0].entityIds).toContain(innerPlateId);
    expect(manualRes.parts[0].holeCount).toBe(2);
  });

  it('Round 10 polish: protects unselected nested blank labels when plate is selected, tight/wide circular cutout labels, leading-space >16KB guard, and non-structured second cleanup pass', () => {
    const profile = createDefaultSplitProfile();

    // 1. Opus R10 P1 (circular & rectangular): selecting ONLY the outer plate + cutout MUST NOT steal the unselected nested blank's label inside the hole!
    for (const shapeKind of ['circle', 'rect'] as const) {
      const mirrorDoc = createBlankDocument(`MirrorHole_${shapeKind}`, 'mm');
      const plateId = addRect(mirrorDoc, 0, 0, 300, 200, 'CUT');
      const cutoutId =
        shapeKind === 'circle'
          ? addCircle(mirrorDoc, 150, 100, 60, 'CUT')
          : addRect(mirrorDoc, 90, 40, 120, 120, 'CUT');
      addRect(mirrorDoc, 125, 75, 50, 50, 'CUT'); // Unselected nested blank inside cutout
      const nestedLabelId = addText(mirrorDoc, 132, 60, 'Pos 9 - NESTED');
      const plateLabelId = addText(mirrorDoc, 20, 170, 'Pos 5 - PLATE');
      const res = analyzeSplitParts(mirrorDoc, profile, { entityIds: [plateId, cutoutId] });
      expect(res.parts.length).toBe(1);
      expect(res.parts[0].textIds).toEqual([plateLabelId]);
      expect(res.parts[0].textIds).not.toContain(nestedLabelId);
      expect(res.parts[0].parsed.partName).toBe('5 PLATE');
      const cleaned = applySplitTextCleanupToDocument(mirrorDoc, res, profile);
      expect(cleaned.affectedTextCount).toBe(1);
      expect(cleaned.doc.entities.some((e) => e.id === nestedLabelId)).toBe(true);
    }

    // 2. Sol R10 P1-1: Wide plate label at (80, 99) whose bbox center enters the nested part AND tight label at (89.9, 99) stay rejected!
    const edgeCircDoc = createBlankDocument('EdgeCircleBarrier', 'mm');
    addRect(edgeCircDoc, 0, 0, 300, 200, 'CUT');
    addCircle(edgeCircDoc, 150, 100, 60, 'CUT');
    const nestedId = addRect(edgeCircDoc, 125, 75, 50, 50, 'CUT');
    const ownId = addText(edgeCircDoc, 132, 60, 'Pos 9 - OWN');
    const widePlateId = addText(edgeCircDoc, 80, 99, 'Pos 5 - VERY WIDE PLATE LABEL CROSSING CIRCLE');
    const tightPlateId = addText(edgeCircDoc, 89.9, 99, 'Pos 6');
    const edgeRes = analyzeSplitParts(edgeCircDoc, profile, { entityIds: [nestedId] });
    expect(edgeRes.parts.length).toBe(1);
    expect(edgeRes.parts[0].textIds).toEqual([ownId]);
    expect(edgeRes.parts[0].textIds).not.toContain(widePlateId);
    expect(edgeRes.parts[0].textIds).not.toContain(tightPlateId);

    // 3. Sol R10 P1-2: Leading spaces in extra property template pushing raw value past 16,384 chars blocks cleanup!
    const padDoc = createBlankDocument('LeadingSpacesLimit', 'mm');
    addRect(padDoc, 0, 0, 100, 50);
    const padTxtId = addText(padDoc, 5, -14, 'Y'.repeat(CUSTOM_PROPERTY_MAX_VALUE_LEN - 4));
    const padProf = createDefaultSplitProfile();
    padProf.freeFieldTemplate = '{part}';
    padProf.extraProperties = [{ key: 'Notes', value: '        {raw}' }]; // 8 leading spaces => 16,388 chars
    const padRes = analyzeSplitParts(padDoc, padProf);
    const padClean = applySplitTextCleanupToDocument(padDoc, padRes, padProf);
    expect(padClean.blockedByPropertyLimit).toBe(true);
    expect(padClean.propertyLimitReason).toBe('length');
    expect(padClean.affectedTextCount).toBe(0);
    expect(padClean.doc.entities.some((e) => e.id === padTxtId)).toBe(true);

    // 4. Sol R10 P1-3: Second unscoped cleanup with writeStructuredProperties=false preserves Pass 1 PartInfo archive!
    const twoPassDoc = createBlankDocument('TwoPassNoStructured', 'mm');
    addRect(twoPassDoc, 0, 0, 100, 50);
    addText(twoPassDoc, 5, -14, 'Pos 1 - FIRST ARCHIVE');
    const noStructProf = createDefaultSplitProfile();
    noStructProf.writeStructuredProperties = false;
    noStructProf.freeFieldName = 'PartInfo';
    const pass1 = applySplitTextCleanupToDocument(twoPassDoc, analyzeSplitParts(twoPassDoc, noStructProf), noStructProf);
    expect(pass1.affectedTextCount).toBe(1);
    expect(pass1.doc.customProperties?.PartInfo).toContain('FIRST ARCHIVE');
    const docPass2 = { ...pass1.doc, entities: [...pass1.doc.entities] };
    addText(docPass2, 5, -14, 'Pos 2 - SECOND ARCHIVE');
    const pass2 = applySplitTextCleanupToDocument(docPass2, analyzeSplitParts(docPass2, noStructProf), noStructProf);
    expect(pass2.affectedTextCount).toBe(1);
    expect(pass2.doc.customProperties?.PartInfo).toContain('FIRST ARCHIVE');
    expect(pass2.doc.customProperties?.SplitPart_01).toContain('SECOND ARCHIVE');

    // 5. Suite 08 L3 catch: Wide label starting under Part 1 whose tail grazes smaller Part 2 ties on bbox distance
    //    and MUST stay attached to Part 1 (closest to insertion origin/anchor), never stolen by smaller Part 2!
    const wideTieDoc = createBlankDocument('WideTextTieBreak', 'mm');
    const wtP1 = addRect(wideTieDoc, 0, 0, 120, 80);
    const wtP2 = addRect(wideTieDoc, 220, 0, 80, 60);
    addText(wideTieDoc, 5, -18, 'Pos 101 - S355 8mm - 4 stk - Bukkes', '0', 10);
    addText(wideTieDoc, 225, -18, 'Pos 102 - AISI 304 3mm - 2 pcs', '0', 10);
    const wtRes = analyzeSplitParts(wideTieDoc, profile);
    expect(wtRes.parts.length).toBe(2);
    const wtPart1 = wtRes.parts.find((p) => p.entityIds.includes(wtP1))!;
    const wtPart2 = wtRes.parts.find((p) => p.entityIds.includes(wtP2))!;
    expect(wtPart1.parsed.partName).toBe('101');
    expect(wtPart2.parsed.partName).toBe('102');
  });

  describe('perforated plate drawn from loose LINE/ARC entities (feedback: one plate split into ~429 parts)', () => {
    const addLine = (doc: CadDocument, x1: number, y1: number, x2: number, y2: number): string => {
      const id = createId();
      doc.entities.push({ ...makeBaseProps(doc), id, layer: '0', type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
      return id;
    };
    const addArc = (doc: CadDocument, cx: number, cy: number, r: number, a0: number, a1: number): string => {
      const id = createId();
      doc.entities.push({
        ...makeBaseProps(doc), id, layer: '0', type: 'arc', center: { x: cx, y: cy }, radius: r,
        startAngle: (a0 * Math.PI) / 180, endAngle: (a1 * Math.PI) / 180,
      });
      return id;
    };

    /**
     * A 560x300 plate with an 8 mm tab notch on the top edge and a stepped right end. The top and bottom
     * edge lines overshoot the step by 12 units (a T-junction, as drafted in the reported file), so no
     * outline endpoint touches the overshooting line's end. The plate is perforated with 52 circle holes
     * plus 3 obround slots built from LINE + ARC pairs. The file is labelled inches but drawn in mm.
     */
    function buildPerforatedPlate(units: 'in' | 'mm') {
      const doc = createBlankDocument('Perforated plate', units);
      const outline = [
        addLine(doc, 0, 300, 100, 300),
        addLine(doc, 100, 300, 100, 292),
        addLine(doc, 100, 292, 115, 292),
        addLine(doc, 115, 292, 115, 300),
        addLine(doc, 115, 300, 572, 300), // overshoots the step corner at x = 560
        addLine(doc, 560, 300, 560, 280),
        addLine(doc, 560, 280, 620, 280),
        addLine(doc, 620, 280, 620, 20),
        addLine(doc, 620, 20, 560, 20),
        addLine(doc, 560, 20, 560, 0),
        addLine(doc, 572, 0, 0, 0), // overshoots the step corner at x = 560
        addLine(doc, 0, 0, 0, 300),
      ];
      const holes: string[] = [];
      for (let row = 0; row < 4; row++) {
        for (let col = 0; col < 13; col++) holes.push(addCircle(doc, 40 + col * 40, 50 + row * 50, 10));
      }
      for (const x of [100, 250, 400]) {
        holes.push(
          addLine(doc, x - 10, 245, x + 10, 245),
          addArc(doc, x + 10, 255, 10, -90, 90),
          addLine(doc, x + 10, 265, x - 10, 265),
          addArc(doc, x - 10, 255, 10, 90, 270),
        );
      }
      const qtyLabel = addText(doc, 100, 440, '3 stk pl 12', 'TEXT', 30);
      const materialLabel = addText(doc, 100, 380, 'Hardox 400 / 450', 'TEXT', 30);
      return { doc, outline, holes, qtyLabel, materialLabel };
    }

    it.each(['in', 'mm'] as const)('keeps the plate as ONE part with all holes and its labels (units %s)', (units) => {
      const { doc, outline, holes, qtyLabel, materialLabel } = buildPerforatedPlate(units);
      const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
      expect(analysis.parts).toHaveLength(1);
      const [plate] = analysis.parts;
      expect(plate.holeCount).toBe(55);
      expect(new Set(plate.entityIds)).toEqual(new Set([...outline, ...holes]));
      expect(plate.textIds.sort()).toEqual([qtyLabel, materialLabel].sort());
      expect(plate.parsed.quantity).toBe(3);
      expect(plate.parsed.thickness).toBe('12mm');
      expect(analysis.unassignedTextIds).toEqual([]);
    });

    it('still splits a perforated plate from a separate part next to it', () => {
      const { doc } = buildPerforatedPlate('in');
      const bar = addRect(doc, 0, -200, 300, 40);
      const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
      expect(analysis.parts).toHaveLength(2);
      expect(analysis.parts.find((p) => p.entityIds.includes(bar))!.entityIds).toEqual([bar]);
    });

    it('never cuts an overshooting outline into pieces at a bend line that ends on its edges', () => {
      const { doc, outline, holes } = buildPerforatedPlate('mm');
      const bend = addLine(doc, 200, 0, 200, 300);
      const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
      expect(analysis.parts).toHaveLength(1);
      expect(analysis.parts[0].holeCount).toBe(55);
      expect(new Set(analysis.parts[0].entityIds)).toEqual(new Set([...outline, ...holes, bend]));
    });

    it('ignores a loose stray line that touches the overshoot and keeps the plate with its holes', () => {
      const { doc, holes } = buildPerforatedPlate('mm');
      addLine(doc, 566, 300, 580, 310);
      const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
      const plate = analysis.parts.find((p) => p.entityIds.includes(holes[0]))!;
      expect(plate.holeCount).toBe(55);
      expect(analysis.parts.filter((p) => p.holeCount === 0 && p.entities.every((e) => e.type === 'circle'))).toHaveLength(0);
    });

    it('ignores a stray line from the overshoot to a separate closed triangle and keeps the plate with its holes', () => {
      const { doc, holes } = buildPerforatedPlate('mm');
      addLine(doc, 566, 300, 580, 310);
      addLine(doc, 580, 310, 590, 310);
      addLine(doc, 590, 310, 585, 320);
      addLine(doc, 585, 320, 580, 310);
      const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
      const plate = analysis.parts.find((p) => p.entityIds.includes(holes[0]))!;
      expect(plate.holeCount).toBe(55);
      expect(holes.every((h) => plate.entityIds.includes(h))).toBe(true);
      expect(analysis.parts.filter((p) => p.holeCount === 0 && p.entities.every((e) => e.type === 'circle'))).toHaveLength(0);
    });

    it('leaves the cut-off overshoot out of the part geometry, its size and the exported part file', () => {
      const doc = createBlankDocument('Side overshoot', 'mm');
      addLine(doc, 0, 100, 200, 100);
      addLine(doc, 200, 100, 200, 0);
      addLine(doc, 200, 0, 0, 0);
      const side = addLine(doc, 0, -10, 0, 110);
      const profile = createDefaultSplitProfile();
      const analysis = analyzeSplitParts(doc, profile);
      expect(analysis.parts).toHaveLength(1);
      const part = analysis.parts[0];
      expect(part.bbox).toEqual({ minX: 0, minY: 0, maxX: 200, maxY: 100 });
      const trimmedSide = part.entities.find((e) => e.id === side) as { p1: { x: number; y: number }; p2: { x: number; y: number } };
      expect([trimmedSide.p1, trimmedSide.p2]).toEqual([{ x: 0, y: 0 }, { x: 0, y: 100 }]);
      // The source drawing itself is not changed.
      expect((doc.entities.find((e) => e.id === side) as { p1: { y: number } }).p1.y).toBe(-10);
      const out = buildSplitPartDocument(doc, resolveSplitPartsForExport(doc, analysis, profile)[0], profile);
      const outBox = out.entities.filter((e) => e.type === 'line').reduce((b, e) => {
        const bb = entityBBox(e, out);
        return { minY: Math.min(b.minY, bb.minY), maxY: Math.max(b.maxY, bb.maxY) };
      }, { minY: Infinity, maxY: -Infinity });
      expect(outBox.maxY - outBox.minY).toBeCloseTo(100, 9);
    });

    it.each(['first', 'last'])('trims an open polyline that overshoots at its %s vertex', (end) => {
      const doc = createBlankDocument('Polyline overshoot', 'mm');
      const u = [{ x: 0, y: -10 }, { x: 0, y: 100 }, { x: 200, y: 100 }, { x: 200, y: 0 }];
      const vertices = end === 'first' ? u : [...u].reverse();
      const polyId = createId();
      doc.entities.push({ ...makeBaseProps(doc), id: polyId, type: 'polyline', closed: false, vertices });
      addLine(doc, 200, 0, 0, 0);
      const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
      expect(analysis.parts).toHaveLength(1);
      expect(analysis.parts[0].bbox).toEqual({ minX: 0, minY: 0, maxX: 200, maxY: 100 });
      const trimmed = analysis.parts[0].entities.find((e) => e.id === polyId) as { vertices: Array<{ x: number; y: number }> };
      const kept = end === 'first' ? trimmed.vertices : [...trimmed.vertices].reverse();
      expect(kept.map(({ x, y }) => ({ x, y }))).toEqual([{ x: 0, y: 0 }, ...u.slice(1)]);
      expect((doc.entities.find((e) => e.id === polyId) as { vertices: unknown[] }).vertices).toEqual(vertices);
    });

    it('cuts the overshoot off the perforated plate edges in the part geometry', () => {
      const { doc, outline } = buildPerforatedPlate('mm');
      const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
      const plate = analysis.parts[0];
      const xs = plate.entities.filter((e) => outline.includes(e.id) && e.type === 'line')
        .flatMap((e) => [(e as { p1: { x: number } }).p1.x, (e as { p2: { x: number } }).p2.x]);
      expect(xs).not.toContain(572);
    });

    it('never makes a phantom part from a dimension-layer line between the overshoot tip and the corner', () => {
      const { doc, holes } = buildPerforatedPlate('mm');
      const dim = addLine(doc, 572, 300, 560, 280);
      (doc.entities.find((e) => e.id === dim) as { layer: string }).layer = 'DIM';
      const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
      expect(analysis.parts).toHaveLength(1);
      expect(analysis.parts[0].holeCount).toBe(55);
      expect(holes.every((h) => analysis.parts[0].entityIds.includes(h))).toBe(true);
    });

    it('keeps the plate outline when a dimension-layer line joins a stray line at the overshoot', () => {
      const { doc, holes } = buildPerforatedPlate('mm');
      addLine(doc, 566, 300, 580, 310);
      const dim = addLine(doc, 580, 310, 560, 280);
      (doc.entities.find((e) => e.id === dim) as { layer: string }).layer = 'DIM';
      const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
      const plate = analysis.parts.find((p) => p.entityIds.includes(holes[0]))!;
      expect(plate.holeCount).toBe(55);
    });

    it('never cuts a closed outline into pieces at a bend line that ends on its edges', () => {
      const doc = createBlankDocument('Bend line', 'mm');
      const outline = [
        addLine(doc, 0, 0, 200, 0),
        addLine(doc, 200, 0, 200, 100),
        addLine(doc, 200, 100, 0, 100),
        addLine(doc, 0, 100, 0, 0),
      ];
      const bend = addLine(doc, 80, 0, 80, 100);
      const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
      expect(analysis.parts).toHaveLength(1);
      expect(new Set(analysis.parts[0].entityIds)).toEqual(new Set([...outline, bend]));
      expect(analysis.parts[0].width).toBe(200);
    });
  });

  it.each(['S355', 'S335'])('keeps a stacked two-line callout together on the part it sits closest to (second line %s)', (second) => {
    // 'S335' is not a known material grade, so the parser reads it as a bare code; the callout is still one label.
    const doc = createBlankDocument('Stacked callout between parts', 'mm');
    const arcPart = addRect(doc, 0, 300, 400, 200);
    const arcLabels = [addText(doc, 0, 540, '6 stk pl 10 mm', 'TEXT', 10), addText(doc, 0, 520, 'S235/335', 'TEXT', 10)];
    const bar = addRect(doc, 0, 0, 300, 40);
    // The top line is nearer the part above, the bottom line nearer the bar: the callout belongs to the bar.
    const barLabels = [addText(doc, 50, 170, '3 stk Flad 15x75x685', 'TEXT', 10), addText(doc, 50, 150, second, 'TEXT', 10)];
    const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
    const byGeometry = (id: string) => analysis.parts.find((p) => p.entityIds.includes(id))!;
    expect(byGeometry(arcPart).textIds.sort()).toEqual([...arcLabels].sort());
    expect(byGeometry(bar).textIds.sort()).toEqual([...barLabels].sort());
    expect(byGeometry(bar).parsed.quantity).toBe(3);
    expect(byGeometry(arcPart).parsed.quantity).toBe(6);
  });

  it('moving another label onto the bar by hand never pushes the bar\'s own callout to the part above (user-test R2)', () => {
    const doc = createBlankDocument('Manual move keeps the stacked callout', 'mm');
    const arcPart = addRect(doc, 0, 300, 400, 200);
    const arcLabels = [addText(doc, 0, 540, '6 stk pl 10 mm', 'TEXT', 10), addText(doc, 0, 520, 'S235', 'TEXT', 10)];
    const bar = addRect(doc, 0, 0, 300, 40);
    const barLabels = [addText(doc, 50, 170, '3 stk Flad 10x115x685', 'TEXT', 10), addText(doc, 50, 150, 'S355', 'TEXT', 10)];
    const otherBar = addRect(doc, 600, 0, 300, 40);
    const otherTop = addText(doc, 650, 70, '3 stk Flad 15x75x685', 'TEXT', 10);
    addText(doc, 650, 50, 'S355', 'TEXT', 10);
    const profile = createDefaultSplitProfile();
    const auto = analyzeSplitParts(doc, profile);
    const barId = auto.parts.find((p) => p.entityIds.includes(bar))!.id;
    expect(auto.parts.find((p) => p.id === barId)!.textIds.sort()).toEqual([...barLabels].sort());
    const moved = analyzeSplitParts(doc, profile, { overrides: { textAssignments: { [otherTop]: barId } } });
    const byGeometry = (id: string) => moved.parts.find((p) => p.entityIds.includes(id))!;
    expect(byGeometry(bar).textIds.sort()).toEqual([...barLabels, otherTop].sort());
    expect(byGeometry(arcPart).textIds.sort()).toEqual([...arcLabels].sort());
    expect(byGeometry(otherBar).textIds).not.toContain(otherTop);
  });

  it('never regroups a callout onto a part whose own size chain already gives its thickness', () => {
    const doc = createBlankDocument('Callout vs own size chain', 'mm');
    const arcPart = addRect(doc, 0, 300, 400, 200);
    addText(doc, 0, 540, '6 stk pl 10 mm', 'TEXT', 10);
    addText(doc, 0, 520, 'S235/335', 'TEXT', 10);
    const bar = addRect(doc, 0, 0, 300, 40);
    const callout = addText(doc, 50, 170, '3 stk Flad 15x75x685', 'TEXT', 10);
    addText(doc, 50, 150, 'S355', 'TEXT', 10);
    const sizeChain = addText(doc, 50, 10, '20x100x300', 'TEXT', 10);
    const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
    const byGeometry = (id: string) => analysis.parts.find((p) => p.entityIds.includes(id))!;
    expect(byGeometry(bar).textIds).toContain(sizeChain);
    expect(byGeometry(bar).textIds).not.toContain(callout);
    expect(byGeometry(bar).parsed.thickness).toBe('20mm');
    expect(byGeometry(arcPart).textIds).toContain(callout);
  });

  describe('stacked-callout regrouping stays narrow', () => {
    const textsOf = (analysis: ReturnType<typeof analyzeSplitParts>, geometryId: string) =>
      analysis.parts.find((p) => p.entityIds.includes(geometryId))!.textIds;

    it('keeps two separate part-number labels between two parts on their own parts', () => {
      const doc = createBlankDocument('Two position labels', 'mm');
      const lower = addRect(doc, 0, 0, 100, 10);
      const upper = addRect(doc, 0, 55, 100, 10);
      const lowerLabel = addText(doc, 20, 15, 'Pos. 101', 'TEXT', 10);
      const upperLabel = addText(doc, 20, 40, 'Pos. 102', 'TEXT', 10);
      const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
      expect(textsOf(analysis, lower)).toEqual([lowerLabel]);
      expect(textsOf(analysis, upper)).toEqual([upperLabel]);
    });

    it('keeps a column of labels beside stacked bars on their own bars', () => {
      const doc = createBlankDocument('Label column', 'mm');
      const bars = [0, 30, 60].map((y) => addRect(doc, 0, y, 300, 15));
      const labels = [0, 30, 60].map((y, i) => addText(doc, -60, y + 3, `Pos ${i + 1}`, 'TEXT', 10));
      const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
      bars.forEach((bar, i) => expect(textsOf(analysis, bar)).toEqual([labels[i]]));
    });

    it.each([['AX-101', 'AX-102'], ['101', '102']])('keeps two bare part codes (%s / %s) on their own parts', (a, b) => {
      const doc = createBlankDocument('Bare part codes', 'mm');
      const lower = addRect(doc, 0, 0, 100, 10);
      const upper = addRect(doc, 0, 58, 100, 10);
      const lowerLabel = addText(doc, 20, 15, a, 'TEXT', 10);
      const upperLabel = addText(doc, 20, 40, b, 'TEXT', 10);
      const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
      expect(textsOf(analysis, lower)).toEqual([lowerLabel]);
      expect(textsOf(analysis, upper)).toEqual([upperLabel]);
    });

    it.each([false, true])('never moves a name or material onto a part that already has one (flipped: %s)', (flip) => {
      // Name above each part, material below it; the lower part's name sits right under the upper part's material.
      const doc = createBlankDocument('Name above, material below', 'mm');
      const y = (v: number) => (flip ? -v : v);
      const upper = addRect(doc, 0, flip ? -240 : 200, 300, 40);
      const lower = addRect(doc, 0, flip ? -140 : 100, 300, 40);
      const upperName = addText(doc, 0, y(250), 'Pos 1', 'TEXT', 10);
      const upperMaterial = addText(doc, 0, y(180), 'S355 5mm', 'TEXT', 10);
      const lowerName = addText(doc, 0, y(150), 'Pos 2', 'TEXT', 10);
      const lowerMaterial = addText(doc, 0, y(80), 'S235 3mm', 'TEXT', 10);
      const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
      expect(textsOf(analysis, upper).sort()).toEqual([upperName, upperMaterial].sort());
      expect(textsOf(analysis, lower).sort()).toEqual([lowerName, lowerMaterial].sort());
    });

    it.each([false, true])('never moves a name that shares its line with a quantity onto an already named part (flipped: %s)', (flip) => {
      const doc = createBlankDocument('Name with quantity', 'mm');
      const y = (v: number) => (flip ? -v : v);
      const upper = addRect(doc, 0, flip ? -240 : 200, 300, 40);
      const lower = addRect(doc, 0, flip ? -140 : 100, 300, 40);
      const upperName = addText(doc, 0, y(250), 'AX-101', 'TEXT', 10);
      const upperMaterial = addText(doc, 0, y(180), 'S355', 'TEXT', 10);
      const lowerName = addText(doc, 0, y(150), 'AX-102 3 stk', 'TEXT', 10);
      const lowerMaterial = addText(doc, 0, y(80), 'S235 3mm', 'TEXT', 10);
      const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
      expect(textsOf(analysis, upper).sort()).toEqual([upperName, upperMaterial].sort());
      expect(textsOf(analysis, lower).sort()).toEqual([lowerName, lowerMaterial].sort());
      const lowerPart = analysis.parts.find((p) => p.entityIds.includes(lower))!;
      expect(lowerPart.parsed.quantity).toBe(3);
      // Name order is the parser's concern (it reads a name only from the first line); checked unflipped only.
      if (!flip) expect(lowerPart.parsed.partName).toBe('AX-102');
    });

    it.each([['AX-101 3 stk', 'AX-102 S355'], ['AX-101 S355', 'AX-102 3 stk'], ['AX-A 3 stk', 'AX-B S355']])(
      'keeps two part codes that share their lines with other fields on their own parts (%s / %s)', (upperText, lowerText) => {
        const doc = createBlankDocument('Two coded callouts', 'mm');
        const upper = addRect(doc, 0, 300, 400, 200);
        const lower = addRect(doc, 0, 0, 300, 40);
        const upperLabel = addText(doc, 50, 170, upperText, 'TEXT', 10);
        const lowerLabel = addText(doc, 50, 150, lowerText, 'TEXT', 10);
        const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
        expect(textsOf(analysis, upper)).toEqual([upperLabel]);
        expect(textsOf(analysis, lower)).toEqual([lowerLabel]);
        expect(analysis.parts.find((p) => p.entityIds.includes(upper))!.parsed.partName).toBe(upperText.split(' ')[0]);
        expect(analysis.parts.find((p) => p.entityIds.includes(lower))!.parsed.partName).toBe(lowerText.split(' ')[0]);
      });

    it('keeps two labels apart when each sits closer to its own part than to the other label', () => {
      const doc = createBlankDocument('Two close labels', 'mm');
      const lower = addRect(doc, 0, 0, 100, 10);
      const upper = addRect(doc, 0, 60, 100, 10);
      const upperLabel = addText(doc, 20, 40, 'Pos 1', 'TEXT', 10);
      const lowerLabel = addText(doc, 20, 15, '3 stk S355', 'TEXT', 10);
      const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
      expect(textsOf(analysis, upper)).toEqual([upperLabel]);
      expect(textsOf(analysis, lower)).toEqual([lowerLabel]);
    });

    it('never moves a label beyond the configured text search distance', () => {
      const doc = createBlankDocument('Search distance cap', 'mm');
      const lower = addRect(doc, 0, 0, 100, 10);
      const upper = addRect(doc, 0, 58, 100, 10);
      const lowerLabel = addText(doc, 20, 15, '4 stk', 'TEXT', 10);
      const upperLabel = addText(doc, 20, 40, 'S355', 'TEXT', 10);
      const profile = createDefaultSplitProfile();
      profile.textSearchDistance = 10;
      const analysis = analyzeSplitParts(doc, profile);
      expect(textsOf(analysis, lower)).toEqual([lowerLabel]);
      expect(textsOf(analysis, upper)).toEqual([upperLabel]);
    });

    it('keeps internal block text with its own INSERT in by-block mode', () => {
      const doc = createBlankDocument('Two blocks', 'mm');
      const blockWithLabel = (name: string, label: string, labelY: number) => {
        doc.blocks[name] = {
          name,
          basePoint: { x: 0, y: 0 },
          attDefs: [],
          entities: [
            {
              ...makeBaseProps(doc), id: createId(), layer: '0', type: 'polyline', closed: true,
              vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 10 }, { x: 0, y: 10 }],
            },
            {
              ...makeBaseProps(doc), id: createId(), layer: 'TEXT', type: 'text',
              position: { x: 20, y: labelY }, text: label, height: 10, rotation: 0, align: 'left',
            },
          ],
        } as CadDocument['blocks'][string];
      };
      blockWithLabel('LOWER', 'Pos. 101', 15);
      blockWithLabel('UPPER', 'S355', -15);
      const insert = (blockName: string, y: number) => {
        const id = createId();
        doc.entities.push({
          ...makeBaseProps(doc), id, type: 'insert', blockName, position: { x: 0, y }, scaleX: 1, scaleY: 1, rotation: 0,
        });
        return id;
      };
      const lowerInsert = insert('LOWER', 0);
      const upperInsert = insert('UPPER', 55);
      const profile = createDefaultSplitProfile();
      profile.detectionMode = 'by-block';
      const analysis = analyzeSplitParts(doc, profile);
      const byInsert = (id: string) => analysis.parts.find((p) => p.entityIds.includes(id))!;
      expect(byInsert(lowerInsert).parsed.partName).toBe('101');
      expect(byInsert(upperInsert).parsed.material).toBe('S355');
      expect(byInsert(upperInsert).parsed.partName).not.toBe('101');
    });
  });
});

describe('nearly closed plate outlines (B1: detected and offered, never silently changed; B3: merged holes)', () => {
  const addLine = (doc: CadDocument, x1: number, y1: number, x2: number, y2: number, layer = '0'): string => {
    const id = createId();
    doc.entities.push({ ...makeBaseProps(doc), id, layer, type: 'line', p1: { x: x1, y: y1 }, p2: { x: x2, y: y2 } });
    return id;
  };
  /** 200x100 plate from four LINEs with one hole; `gap` opens the outline at the bottom-left corner. */
  const gapPlate = (gap: number) => {
    const doc = createBlankDocument('Gap plate', 'mm');
    addLine(doc, 0, 0, 200, 0);
    addLine(doc, 200, 0, 200, 100);
    addLine(doc, 200, 100, 0, 100);
    addLine(doc, 0, 100, 0, gap);
    const hole = addCircle(doc, 100, 50, 10);
    return { doc, hole };
  };
  const exportOf = (doc: CadDocument, analysis: ReturnType<typeof analyzeSplitParts>, index = 0) => {
    const profile = createDefaultSplitProfile();
    return buildSplitPartDocument(doc, resolveSplitPartsForExport(doc, analysis, profile)[index], profile);
  };

  it.each([0.06, 0.2, 0.4])('reports a %d mm corner gap with the hole it would hold, and changes nothing', (gap) => {
    const { doc, hole } = gapPlate(gap);
    const before = JSON.stringify(doc.entities);
    const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
    expect(JSON.stringify(doc.entities)).toBe(before);
    // Still split as drawn: the plate outline and its hole as separate parts.
    expect(analysis.parts).toHaveLength(2);
    const plate = analysis.parts.find((p) => p.openOutline);
    const holePart = analysis.parts.find((p) => p.entityIds.includes(hole));
    expect(plate?.openOutline?.gaps.map((g) => g.length)).toEqual([expect.closeTo(gap, 6)]);
    expect(plate?.openOutline?.enclosedPartIds).toEqual([holePart?.id]);
    expect(holePart?.openOutline).toBeUndefined();
  });

  it('after the user closes the gaps the hole belongs to the plate and the export holds the closing line', () => {
    const { doc, hole } = gapPlate(0.2);
    const profile = createDefaultSplitProfile();
    const plate = analyzeSplitParts(doc, profile).parts.find((p) => p.openOutline);
    const { doc: closed, addedIds } = closeOutlineGaps(doc, plate!.openOutline!.gaps);
    expect(addedIds).toHaveLength(1);
    const analysis = analyzeSplitParts(closed, profile);
    expect(analysis.parts).toHaveLength(1);
    expect(analysis.parts[0].holeCount).toBe(1);
    expect(analysis.parts[0].entityIds).toEqual(expect.arrayContaining([hole, addedIds[0]]));
    expect(analysis.parts[0].openOutline).toBeUndefined();
    const out = exportOf(closed, analysis);
    expect(out.entities.filter((e) => e.type === 'circle')).toHaveLength(1);
    expect(out.entities.filter((e) => e.type === 'line')).toHaveLength(5);
    const dxf = writeDxf(out);
    const lines = parseDxf(dxf).entities.filter((e) => e.type === 'line');
    expect(lines.some((e) => e.type === 'line' && [e.p1, e.p2].some((p) => Math.abs(p.x) < 1e-9 && Math.abs(p.y - 0.2) < 1e-9)
      && [e.p1, e.p2].some((p) => Math.abs(p.x) < 1e-9 && Math.abs(p.y) < 1e-9))).toBe(true);
  });

  it('reports nothing for closed plates, real openings or strokes inside a closed plate', () => {
    const doc = createBlankDocument('Closed', 'mm');
    addRect(doc, 0, 0, 200, 100);
    addCircle(doc, 50, 50, 10);
    addLine(doc, 300, 0, 500, 0);
    addLine(doc, 500, 0, 500, 100);
    addLine(doc, 500, 100, 300, 100);
    addLine(doc, 300, 100, 300, 0);
    addLine(doc, 300, 0, 399.9, 49.95);
    addLine(doc, 500, 100, 400.1, 50.05);
    addCircle(doc, 350, 75, 5);
    const { doc: opening } = gapPlate(1);
    for (const d of [doc, opening]) {
      expect(analyzeSplitParts(d, createDefaultSplitProfile()).parts.every((p) => !p.openOutline)).toBe(true);
    }
  });

  it('reports nothing when contour chaining is off', () => {
    const { doc } = gapPlate(0.2);
    const analysis = analyzeSplitParts(doc, { ...createDefaultSplitProfile(), autoChainOpenContours: false });
    expect(analysis.parts.every((p) => !p.openOutline)).toBe(true);
  });

  it('keeps the report on a merged part, without the parts merged into it', () => {
    const { doc } = gapPlate(0.2);
    const profile = createDefaultSplitProfile();
    const split = analyzeSplitParts(doc, profile);
    const merged = analyzeSplitParts(doc, profile, { overrides: { mergedGroups: [split.parts.map((p) => p.id)] } });
    expect(merged.parts).toHaveLength(1);
    expect(merged.parts[0].openOutline?.gaps).toHaveLength(1);
    expect(merged.parts[0].openOutline?.enclosedPartIds).toEqual([]);
    expect(merged.parts[0].holeCount).toBe(1);
  });

  it('keeps a manual merge and the newest part edits when a gap is closed and undone (Sol R1)', () => {
    const { doc, hole } = gapPlate(0.3);
    const outside = addCircle(doc, 300, 50, 10);
    const profile = createDefaultSplitProfile();
    const raw = (d: CadDocument) => analyzeSplitParts(d, profile).parts.map((p) => ({ id: p.id, entityIds: p.entityIds }));
    const split = analyzeSplitParts(doc, profile);
    const plate = split.parts.find((p) => p.openOutline)!;
    const circle = split.parts.find((p) => p.entityIds.includes(outside))!;
    const overrides = { mergedGroups: [[plate.id, circle.id]] };
    const mergedId = `merged-${plate.id}+${circle.id}`;
    const merged = analyzeSplitParts(doc, profile, { overrides });
    expect(merged.parts.map((p) => p.id)).toContain(mergedId);

    // Close the gap: the plate gets a new id; the merge and its edits follow it
    const { doc: closed, addedIds } = closeOutlineGaps(doc, plate.openOutline!.gaps);
    const toClosed = remapSplitStateToRedetectedParts(raw(doc), raw(closed), overrides, { [mergedId]: { partName: 'A' } });
    const afterClose = analyzeSplitParts(closed, profile, { overrides: toClosed.overrides });
    expect(afterClose.parts).toHaveLength(1);
    expect(afterClose.parts[0].mergedFromIds).toHaveLength(2);
    expect(afterClose.parts[0].entityIds).toEqual(expect.arrayContaining([hole, outside, addedIds[0]]));
    expect(afterClose.parts[0].holeCount).toBe(1);
    const closedMergedId = afterClose.parts[0].id;
    expect(toClosed.partIdMap.get(mergedId)).toBe(closedMergedId);
    expect(toClosed.partEdits[closedMergedId]?.partName).toBe('A');

    // Rename to B, then undo the close: B (not the stale A) belongs to the re-opened merged part
    const edits = { ...toClosed.partEdits, [closedMergedId]: { partName: 'B' }, [mergedId]: { partName: 'A' } };
    const toOpen = remapSplitStateToRedetectedParts(raw(closed), raw(doc), toClosed.overrides, edits);
    const afterUndo = analyzeSplitParts(doc, profile, { overrides: toOpen.overrides });
    const reopened = afterUndo.parts.find((p) => p.mergedFromIds)!;
    expect(reopened.id).toBe(mergedId);
    expect(toOpen.partEdits[mergedId]?.partName).toBe('B');
  });

  it('moves text assignments to the re-detected part and drops a merge whose members became one part', () => {
    const before = [{ id: 'open-a', entityIds: ['l1', 'l2'] }, { id: 'part-c', entityIds: ['c1'] }];
    const after = [{ id: 'part-chain:l1', entityIds: ['l1', 'l2', 'c1', 'gap'] }];
    const r = remapSplitStateToRedetectedParts(before, after,
      { mergedGroups: [['open-a', 'part-c']], textAssignments: { t1: 'part-c', t2: null, t3: 'merged-open-a+part-c' } },
      { 'merged-open-a+part-c': { partName: 'Plate' }, 'part-c': { partName: 'Hole' } });
    expect(r.overrides.mergedGroups).toEqual([]);
    expect(r.overrides.textAssignments).toEqual({ t1: 'part-chain:l1', t2: null, t3: 'part-chain:l1' });
    expect(r.partEdits).toEqual({ 'part-chain:l1': { partName: 'Plate' }, 'part-c': { partName: 'Hole' } });
  });

  const spans = (d: CadDocument, overrides?: SplitManualOverrides) =>
    analyzeSplitParts(d, createDefaultSplitProfile(), { overrides }).parts.map((p) => ({
      id: p.id,
      entityIds: p.entityIds,
      bbox: p.bbox,
    }));
  const octagonPlate = () => {
    const { doc } = gapPlate(0.3);
    doc.entities = doc.entities.filter((e) => e.type !== 'circle');
    const pts = Array.from({ length: 8 }, (_, i) => ({ x: 100 + 20 * Math.cos((i * Math.PI) / 4), y: 50 + 20 * Math.sin((i * Math.PI) / 4) }));
    const hole = pts.map((p, i) => addLine(doc, p.x, p.y, pts[(i + 1) % 8].x, pts[(i + 1) % 8].y));
    return { doc, hole };
  };

  it('keeps the plate edits and merge on the outline, not on a hole drawn with more lines, across Close and Undo (Sol R2)', () => {
    const { doc, hole } = octagonPlate();
    const outside = addCircle(doc, 300, 50, 10);
    const profile = createDefaultSplitProfile();
    const split = analyzeSplitParts(doc, profile);
    const plate = split.parts.find((p) => p.openOutline)!;
    const holePart = split.parts.find((p) => p.entityIds.includes(hole[0]))!;
    const circle = split.parts.find((p) => p.entityIds.includes(outside))!;
    expect(holePart.entityIds.length).toBeGreaterThan(plate.entityIds.length);

    // Without a merge: name and quantity stay on the plate
    const { doc: closed } = closeOutlineGaps(doc, plate.openOutline!.gaps);
    const toClosed = remapSplitStateToRedetectedParts(spans(doc), spans(closed), {}, { [plate.id]: { partName: 'Plate A', quantity: 7 } });
    const closedPlate = analyzeSplitParts(closed, profile).parts.find((p) => p.entityIds.includes(hole[0]))!;
    expect(toClosed.partEdits[closedPlate.id]).toEqual({ partName: 'Plate A', quantity: 7 });
    const toOpen = remapSplitStateToRedetectedParts(spans(closed), spans(doc), {}, toClosed.partEdits);
    expect(toOpen.partIdMap.get(closedPlate.id)).toBe(plate.id);
    expect(toOpen.partEdits[plate.id]).toEqual({ partName: 'Plate A', quantity: 7 });
    expect(toOpen.partEdits[holePart.id]).toBeUndefined();

    // With the plate merged with a part outside it: Undo merges the outline again, not the hole
    const overrides = { mergedGroups: [[plate.id, circle.id]] };
    const closedRemap = remapSplitStateToRedetectedParts(spans(doc), spans(closed), overrides, {});
    const openRemap = remapSplitStateToRedetectedParts(spans(closed), spans(doc), closedRemap.overrides, {});
    expect(openRemap.overrides.mergedGroups).toEqual([[plate.id, circle.id]]);
    const reopened = analyzeSplitParts(doc, profile, { overrides: openRemap.overrides });
    expect(reopened.parts.find((p) => p.mergedFromIds)?.entityIds).not.toContain(hole[0]);
    expect(reopened.parts.find((p) => p.id === holePart.id)).toBeDefined();
  });

  it('never moves a hole switched off onto the plate it joins when the gap closes (Opus R2)', () => {
    const { doc, hole } = gapPlate(0.3);
    const split = analyzeSplitParts(doc, createDefaultSplitProfile());
    const plate = split.parts.find((p) => p.openOutline)!;
    const holePart = split.parts.find((p) => p.entityIds.includes(hole))!;
    const { doc: closed } = closeOutlineGaps(doc, plate.openOutline!.gaps);
    const r = remapSplitStateToRedetectedParts(spans(doc), spans(closed), {}, { [holePart.id]: { enabled: false } });
    const closedPlate = analyzeSplitParts(closed, createDefaultSplitProfile()).parts[0];
    expect(r.partIdMap.get(holePart.id)).toBe(closedPlate.id);
    expect(r.partEdits[closedPlate.id]).toBeUndefined();
    expect(r.partEdits[holePart.id]).toEqual({ enabled: false });
  });

  it('joins two merges that come to share a part when a gap closes, keeping both their names and texts (Sol R2)', () => {
    const { doc, hole } = gapPlate(0.3);
    const a = addCircle(doc, 300, 50, 10);
    const b = addCircle(doc, 400, 50, 5);
    const profile = createDefaultSplitProfile();
    const split = analyzeSplitParts(doc, profile);
    const idOf = (entityId: string) => split.parts.find((p) => p.entityIds.includes(entityId))!.id;
    const plate = split.parts.find((p) => p.openOutline)!.id;
    const overrides = { mergedGroups: [[plate, idOf(a)], [idOf(hole), idOf(b)]], textAssignments: { t1: `merged-${idOf(hole)}+${idOf(b)}` } };
    const firstId = `merged-${plate}+${idOf(a)}`;
    const secondId = `merged-${idOf(hole)}+${idOf(b)}`;
    const merged = analyzeSplitParts(doc, profile, { overrides });
    expect(merged.parts.map((p) => p.id)).toEqual(expect.arrayContaining([firstId, secondId]));

    const { doc: closed } = closeOutlineGaps(doc, split.parts.find((p) => p.openOutline)!.openOutline!.gaps);
    const r = remapSplitStateToRedetectedParts(spans(doc), spans(closed), overrides, { [firstId]: { partName: 'Big' }, [secondId]: { partName: 'Small' } });
    expect(r.overrides.mergedGroups).toHaveLength(1);
    const after = analyzeSplitParts(closed, profile, { overrides: r.overrides });
    expect(after.parts).toHaveLength(1);
    const joined = after.parts[0];
    expect(joined.entityIds).toEqual(expect.arrayContaining([hole, a, b]));
    expect(r.partIdMap.get(firstId)).toBe(joined.id);
    expect(r.partIdMap.get(secondId)).toBe(joined.id);
    expect(r.overrides.textAssignments).toEqual({ t1: joined.id });
    expect(r.partEdits[joined.id]).toEqual({ partName: 'Big' });
    expect(r.partEdits[secondId]).toEqual({ partName: 'Small' });
  });

  it('puts back exactly the merges, hole texts and names from before a Close on Undo, saying nothing more when nothing changed since (Sol R3)', () => {
    const { doc, hole } = gapPlate(0.3);
    const a = addCircle(doc, 300, 50, 10);
    const b = addCircle(doc, 400, 50, 5);
    const profile = createDefaultSplitProfile();
    const split = analyzeSplitParts(doc, profile);
    const idOf = (entityId: string) => split.parts.find((p) => p.entityIds.includes(entityId))!.id;
    const plate = split.parts.find((p) => p.openOutline)!;
    const [P, H, A, B] = [plate.id, idOf(hole), idOf(a), idOf(b)];
    const { doc: closed, addedIds } = closeOutlineGaps(doc, plate.openOutline!.gaps);
    const cases: SplitGapDialogState[] = [
      // A merge of the plate and its hole (one part once closed), with its name
      { overrides: { mergedGroups: [[P, H]] }, partEdits: { [`merged-${P}+${H}`]: { partName: 'Plate' } } },
      // Two merges the Close joins into one, each with its own name and texts
      {
        overrides: { mergedGroups: [[P, A], [H, B]], textAssignments: { t1: `merged-${H}+${B}` } },
        partEdits: { [`merged-${P}+${A}`]: { partName: 'Big' }, [`merged-${H}+${B}`]: { partName: 'Small' } },
      },
      // A label assigned to the hole, and the hole switched off
      { overrides: { textAssignments: { label: H } }, partEdits: { [H]: { enabled: false } } },
    ];
    for (const before of cases) {
      const c = remapSplitStateToRedetectedParts(spans(doc), spans(closed), before.overrides, before.partEdits);
      const step: SplitGapCloseStep = { lineIds: addedIds, before, after: { overrides: c.overrides, partEdits: c.partEdits } };
      const plan = splitGapUndoOf([step], { overrides: c.overrides, partEdits: c.partEdits })!;
      expect(plan.lineIds).toEqual(addedIds);
      expect(plan.revertsLaterChanges).toBe(false);
      expect(plan.restore).toEqual(before);
      // Every part the restored state names exists again once the lines are out
      const reopened = analyzeSplitParts(doc, profile, { overrides: plan.restore.overrides });
      const ids = new Set(reopened.parts.map((p) => p.id));
      for (const id of Object.keys(plan.restore.partEdits)) expect(ids.has(id) || split.parts.some((p) => p.id === id)).toBe(true);
      for (const id of Object.values(plan.restore.overrides.textAssignments ?? {})) expect(ids.has(id!)).toBe(true);
    }
  });

  it('keeps a neighbour that held a stray plate line on its own id when the gap closes (Opus R3)', () => {
    const doc = createBlankDocument('Neighbour', 'mm');
    addLine(doc, 0, 0.3, 0, 50);
    addLine(doc, 0, 50, 0, 100);
    addLine(doc, 0, 100, 200, 100);
    addLine(doc, 200, 100, 200, 0);
    addLine(doc, 200, 0, 0, 0);
    addCircle(doc, 100, 50, 10);
    const q = [addLine(doc, -41, 30, -1, 30), addLine(doc, -1, 30, -1, 70), addLine(doc, -1, 70, -41, 70), addLine(doc, -41, 70, -41, 30)];
    const split = analyzeSplitParts(doc, createDefaultSplitProfile());
    const Q = split.parts.find((p) => p.entityIds.includes(q[0]))!;
    const plate = split.parts.find((p) => p.openOutline)!;
    expect(Q.entityIds.length).toBeGreaterThan(4);
    const { doc: closed } = closeOutlineGaps(doc, plate.openOutline!.gaps);
    const r = remapSplitStateToRedetectedParts(spans(doc), spans(closed), { textAssignments: { t: Q.id }, mergedGroups: [] }, { [Q.id]: { partName: 'Q' } });
    const closedQ = analyzeSplitParts(closed, createDefaultSplitProfile()).parts.find((p) => p.entityIds.includes(q[0]))!;
    expect(closedQ.id).toBe(Q.id);
    expect(r.partIdMap.get(Q.id)).toBe(Q.id);
    expect(r.overrides.textAssignments).toEqual({ t: Q.id });
    expect(r.partEdits).toEqual({ [Q.id]: { partName: 'Q' } });
  });

  it('keeps a neighbour lying in the notch of a gapped U plate on its own id when the gap closes (Opus R4)', () => {
    const doc = createBlankDocument('Notch', 'mm');
    addLine(doc, 0, 0, 200, 0);
    addLine(doc, 200, 0, 200, 100);
    addLine(doc, 200, 100, 130, 100);
    addLine(doc, 130, 100, 130, 40);
    addLine(doc, 130, 40, 70, 40);
    addLine(doc, 70, 40, 70, 70);
    addLine(doc, 70, 70, 70, 100);
    addLine(doc, 70, 100, 0, 100);
    addLine(doc, 0, 100, 0, 0.3);
    addCircle(doc, 35, 20, 8);
    const q = [addLine(doc, 71, 50, 101, 50), addLine(doc, 101, 50, 101, 90), addLine(doc, 101, 90, 71, 90), addLine(doc, 71, 90, 71, 50)];
    const split = analyzeSplitParts(doc, createDefaultSplitProfile());
    const Q = split.parts.find((p) => p.entityIds.includes(q[0]))!;
    const plate = split.parts.find((p) => p.openOutline)!;
    expect(Q.entityIds.length).toBeGreaterThan(4);
    const { doc: closed } = closeOutlineGaps(doc, plate.openOutline!.gaps);
    const closedSplit = analyzeSplitParts(closed, createDefaultSplitProfile());
    const closedQ = closedSplit.parts.find((p) => p.entityIds.includes(q[0]))!;
    expect(closedQ.id).toBe(Q.id);
    const r = remapSplitStateToRedetectedParts(spans(doc), spans(closed), { textAssignments: { t: Q.id }, mergedGroups: [] }, { [Q.id]: { partName: 'Q' } });
    expect(r.partIdMap.get(Q.id)).toBe(Q.id);
    expect(r.overrides.textAssignments).toEqual({ t: Q.id });
    // Undo: the closed plate still goes back to its outline
    const back = remapSplitStateToRedetectedParts(spans(closed), spans(doc), r.overrides, r.partEdits);
    const closedPlate = closedSplit.parts.find((p) => p.entityIds.includes(plate.entityIds[0]))!;
    expect(back.partIdMap.get(closedPlate.id)).toBe(plate.id);
  });

  it('still counts a hole merged into another part as a hole inside that is exported separately (user-test R4)', () => {
    const { doc, hole } = gapPlate(0.3);
    const a = addCircle(doc, 300, 50, 10);
    const b = addCircle(doc, 400, 50, 5);
    const split = analyzeSplitParts(doc, createDefaultSplitProfile());
    const idOf = (entityId: string) => split.parts.find((p) => p.entityIds.includes(entityId))!.id;
    const P = split.parts.find((p) => p.openOutline)!.id;
    const merged = analyzeSplitParts(doc, createDefaultSplitProfile(), { overrides: { mergedGroups: [[P, idOf(a)], [idOf(hole), idOf(b)]] } });
    const plate = merged.parts.find((p) => p.id === `merged-${P}+${idOf(a)}`)!;
    expect(plate.openOutline?.enclosedPartIds).toEqual([`merged-${idOf(hole)}+${idOf(b)}`]);
  });

  it('gives the plate edits back to the open plate on Undo even when a neighbour holds some of its lines (Opus R5)', () => {
    const doc = createBlankDocument('Neighbour and octagon', 'mm');
    addLine(doc, 0, 0.3, 0, 50);
    addLine(doc, 0, 50, 0, 100);
    addLine(doc, 0, 100, 200, 100);
    addLine(doc, 200, 100, 200, 0);
    addLine(doc, 200, 0, 0, 0);
    const pts = Array.from({ length: 8 }, (_, i) => ({ x: 100 + 20 * Math.cos((i * Math.PI) / 4), y: 50 + 20 * Math.sin((i * Math.PI) / 4) }));
    const octagon = pts.map((p, i) => addLine(doc, p.x, p.y, pts[(i + 1) % 8].x, pts[(i + 1) % 8].y));
    const q = [addLine(doc, -41, 10, -1, 10), addLine(doc, -1, 10, -1, 90), addLine(doc, -1, 90, -41, 90), addLine(doc, -41, 90, -41, 10)];
    const split = analyzeSplitParts(doc, createDefaultSplitProfile());
    const Q = split.parts.find((p) => p.entityIds.includes(q[0]))!;
    const plate = split.parts.find((p) => p.openOutline)!;
    const holePart = split.parts.find((p) => p.entityIds.includes(octagon[0]))!;
    expect(Q.entityIds.length).toBeGreaterThan(4);
    expect(holePart.entityIds.length).toBeGreaterThan(plate.entityIds.length);
    const { doc: closed } = closeOutlineGaps(doc, plate.openOutline!.gaps);
    const closedPlate = analyzeSplitParts(closed, createDefaultSplitProfile()).parts.find((p) => p.entityIds.includes(octagon[0]))!;
    const back = remapSplitStateToRedetectedParts(spans(closed), spans(doc), {}, { [closedPlate.id]: { partName: 'PLATE' } });
    expect(back.partIdMap.get(closedPlate.id)).toBe(plate.id);
    expect(back.partEdits).toEqual({ [plate.id]: { partName: 'PLATE' } });
  });

  it('moves a text assigned to a hole to the merged plate it joins when the gap closes (Sol R5)', () => {
    const { doc, hole } = gapPlate(0.3);
    const a = addCircle(doc, 300, 50, 10);
    const split = analyzeSplitParts(doc, createDefaultSplitProfile());
    const idOf = (entityId: string) => split.parts.find((p) => p.entityIds.includes(entityId))!.id;
    const plate = split.parts.find((p) => p.openOutline)!;
    const [P, H, A] = [plate.id, idOf(hole), idOf(a)];
    const { doc: closed } = closeOutlineGaps(doc, plate.openOutline!.gaps);
    const r = remapSplitStateToRedetectedParts(spans(doc), spans(closed), { mergedGroups: [[P, A]], textAssignments: { label: H } }, { [H]: { enabled: false } });
    const after = analyzeSplitParts(closed, createDefaultSplitProfile(), { overrides: r.overrides });
    expect(after.parts).toHaveLength(1);
    expect(r.overrides.textAssignments).toEqual({ label: after.parts[0].id });
    expect(r.partEdits[after.parts[0].id]).toBeUndefined();
  });

  /** Plates P and Q side by side, each with a 0.3 mm corner gap and a hole (HP, HQ), and a circle A. */
  const twoGapPlates = () => {
    const { doc, hole } = gapPlate(0.3);
    const q = [addLine(doc, 300, 0, 500, 0), addLine(doc, 500, 0, 500, 100), addLine(doc, 500, 100, 300, 100), addLine(doc, 300, 100, 300, 0.3)];
    const hq = addCircle(doc, 400, 50, 10);
    const a = addCircle(doc, 700, 50, 10);
    const ids = (d: CadDocument) => {
      const parts = analyzeSplitParts(d, createDefaultSplitProfile()).parts;
      const of = (entityId: string) => parts.find((p) => p.entityIds.includes(entityId))!;
      return { P: of(doc.entities[0].id), HP: of(hole).id, Q: of(q[0]), HQ: of(hq).id, A: of(a).id };
    };
    return { doc, ids };
  };
  /** The dialog's Close: draw the lines, move the state to the re-detected parts, record the step. */
  const closeStep = (d: CadDocument, gaps: Parameters<typeof closeOutlineGaps>[1], before: SplitGapDialogState) => {
    const { doc: next, addedIds } = closeOutlineGaps(d, gaps);
    const r = remapSplitStateToRedetectedParts(spans(d), spans(next), before.overrides, before.partEdits);
    const after: SplitGapDialogState = { overrides: r.overrides, partEdits: r.partEdits };
    const step: SplitGapCloseStep = { lineIds: addedIds, before, after };
    return { next, step, after };
  };

  it.each([
    ['a merge of the still-open plate and its hole', (Q: string, HQ: string): SplitGapDialogState => ({
      overrides: { mergedGroups: [[Q, HQ]] }, partEdits: { [`merged-${Q}+${HQ}`]: { partName: 'Q plate' } },
    })],
    ['a text assigned to the hole of the still-open plate', (_Q: string, HQ: string): SplitGapDialogState => ({
      overrides: { textAssignments: { label: HQ } }, partEdits: {},
    })],
  ])('keeps %s made between two Closes when the second Close is undone (Sol R7)', (_name, made) => {
    const { doc, ids } = twoGapPlates();
    const profile = createDefaultSplitProfile();
    const s0: SplitGapDialogState = { overrides: {}, partEdits: {} };
    const first = closeStep(doc, ids(doc).P.openOutline!.gaps, s0);
    // Between the Closes: the user changes the still-open plate Q
    const { Q, HQ } = ids(first.next);
    const s1 = made(Q.id, HQ);
    const s1Full: SplitGapDialogState = {
      overrides: { ...first.after.overrides, ...s1.overrides },
      partEdits: { ...first.after.partEdits, ...s1.partEdits },
    };
    const second = closeStep(first.next, Q.openOutline!.gaps, s1Full);
    const steps = [first.step, second.step];

    // Undo right after the second Close: exactly the state the user made in between, nothing more reverted
    const undo2 = splitGapUndoOf(steps, second.after)!;
    expect(undo2.revertsLaterChanges).toBe(false);
    expect(undo2.lineIds).toEqual(second.step.lineIds);
    expect(undo2.restore).toEqual(s1Full);
    const reopened = analyzeSplitParts(first.next, profile, { overrides: undo2.restore.overrides });
    for (const id of Object.keys(undo2.restore.partEdits)) expect(reopened.parts.some((p) => p.id === id)).toBe(true);
    for (const id of Object.values(undo2.restore.overrides.textAssignments ?? {})) expect(reopened.parts.some((p) => p.id === id)).toBe(true);

    // The next Undo (the first Close) reverts that change too, and says so before the click
    const undo1 = splitGapUndoOf(steps.slice(0, 1), undo2.restore)!;
    expect(undo1.lineIds).toEqual(first.step.lineIds);
    expect(undo1.revertsLaterChanges).toBe(true);
    expect(undo1.restore).toEqual(s0);
  });

  it('says before the click when an Undo of a Close also reverts what was changed since, and never guesses', () => {
    const { doc, ids } = twoGapPlates();
    const { P, A } = ids(doc);
    const s0: SplitGapDialogState = { overrides: { textAssignments: { t: P.id } }, partEdits: { [P.id]: { partName: 'P' } } };
    const first = closeStep(doc, P.openOutline!.gaps, s0);
    const C = ids(first.next).P.id;
    // Renamed, merged and relabelled after the Close
    const changed: SplitGapDialogState = {
      overrides: { mergedGroups: [[C, A]], textAssignments: { t: `merged-${C}+${A}` } },
      partEdits: { [`merged-${C}+${A}`]: { partName: 'PA' } },
    };
    const plan = splitGapUndoOf([first.step], changed)!;
    expect(plan.revertsLaterChanges).toBe(true);
    expect(plan.restore).toEqual(s0);
    // A step whose re-detection never came in cannot tell, so it warns
    expect(splitGapUndoOf([{ ...first.step, after: null }], first.after)!.revertsLaterChanges).toBe(true);
    expect(splitGapUndoOf([], s0)).toBeNull();
  });

  it('follows the selection and the parts shown to parts that exist once Undo put the earlier merges back (Opus R8)', () => {
    const { doc, hole } = gapPlate(0.3);
    const o = addCircle(doc, 300, 50, 10);
    const profile = createDefaultSplitProfile();
    const split = analyzeSplitParts(doc, profile);
    const idOf = (entityId: string) => split.parts.find((p) => p.entityIds.includes(entityId))!.id;
    const plate = split.parts.find((p) => p.openOutline)!;
    const [P, H, O] = [plate.id, idOf(hole), idOf(o)];
    const { doc: closed } = closeOutlineGaps(doc, plate.openOutline!.gaps);
    const C = analyzeSplitParts(closed, profile).parts.find((p) => p.entityIds.includes(plate.entityIds[0]))!.id;
    const existsAfterUndo = (restored: SplitManualOverrides, ids: string[]) => {
      const parts = new Set(analyzeSplitParts(doc, profile, { overrides: restored }).parts.map((p) => p.id));
      return ids.length > 0 && ids.every((id) => parts.has(id));
    };
    // A: plate and hole merged before the Close (one part once closed); Undo puts the merge back
    const a = { mergedGroups: [[P, H]] };
    const atUndoA = remapSplitStateToRedetectedParts(spans(doc), spans(closed), a, {}).overrides;
    const mapA = splitGapUndoPartIds(spans(closed), spans(doc), atUndoA, a);
    expect(mapA(C)).toEqual([`merged-${P}+${H}`]);
    expect(existsAfterUndo(a, mapA(C))).toBe(true);
    // B: the closed plate merged with O after the Close; Undo reverts that merge
    const atUndoB = { mergedGroups: [[C, O]] };
    const mapB = splitGapUndoPartIds(spans(closed), spans(doc), atUndoB, {});
    expect(mapB(`merged-${C}+${O}`)).toEqual([P, O]);
    expect(existsAfterUndo({}, mapB(`merged-${C}+${O}`))).toBe(true);
    expect(mapB(O)).toEqual([O]);
  });

  it('puts the detection settings from before the Close back on Undo, so the restored names land on parts that exist (Sol R8)', () => {
    const { doc } = gapPlate(0.3);
    const profile = createDefaultSplitProfile();
    const plate = analyzeSplitParts(doc, profile).parts.find((p) => p.openOutline)!;
    const before: SplitGapDialogState = {
      overrides: {}, partEdits: { [plate.id]: { partName: 'P-before-close' } }, analysisSettings: splitAnalysisSettingsOf(profile),
    };
    const { doc: closed, addedIds } = closeOutlineGaps(doc, plate.openOutline!.gaps);
    const c = remapSplitStateToRedetectedParts(spans(doc), spans(closed), before.overrides, before.partEdits);
    const after: SplitGapDialogState = { overrides: c.overrides, partEdits: c.partEdits, analysisSettings: splitAnalysisSettingsOf(profile) };
    // The user switches detection to proximity clusters and edits the file name template after the Close
    const changed = { ...profile, detectionMode: 'proximity-clusters' as const, fileNameTemplate: 'KEEP-{name}' };
    const plan = splitGapUndoOf([{ lineIds: addedIds, before, after }], { ...after, analysisSettings: splitAnalysisSettingsOf(changed) })!;
    expect(plan.revertsLaterChanges).toBe(true);
    // The dialog puts back only the detection settings: the template typed since stays
    const restoredProfile = { ...changed, ...plan.restore.analysisSettings };
    expect(restoredProfile.detectionMode).toBe(profile.detectionMode);
    expect(restoredProfile.fileNameTemplate).toBe('KEEP-{name}');
    expect(getSplitAnalysisProfileKey(restoredProfile)).toBe(getSplitAnalysisProfileKey(profile));
    const reopened = analyzeSplitParts(doc, restoredProfile);
    expect(reopened.parts.some((p) => p.id === plate.id)).toBe(true);
    expect(resolveSplitPartsForExport(doc, reopened, restoredProfile, plan.restore.partEdits).some((r) => r.partName === 'P-before-close')).toBe(true);
    // An export-only change after the Close is not a change Undo reverts
    const templateOnly = { ...profile, fileNameTemplate: 'KEEP-{name}' };
    expect(splitGapUndoOf([{ lineIds: addedIds, before, after }], { ...after, analysisSettings: splitAnalysisSettingsOf(templateOnly) })!.revertsLaterChanges).toBe(false);
  });

  it('sees the closing line of an outline that becomes an ignored enclosing frame (Sol R9)', () => {
    const doc = createBlankDocument('Frame', 'mm');
    const frameLine = (x1: number, y1: number, x2: number, y2: number) => addLine(doc, x1, y1, x2, y2, 'BORDER');
    frameLine(0, 0, 420, 0);
    frameLine(420, 0, 420, 297);
    frameLine(420, 297, 0, 297);
    frameLine(0, 297, 0, 0.3);
    addCircle(doc, 100, 100, 20);
    addCircle(doc, 300, 150, 30);
    const profile = createDefaultSplitProfile();
    const open = analyzeSplitParts(doc, profile);
    const gaps = open.parts.flatMap((p) => p.openOutline?.gaps ?? []);
    expect(gaps).toHaveLength(1);
    const { doc: closed, addedIds } = closeOutlineGaps(doc, gaps);
    const after = analyzeSplitParts(closed, profile);
    const lines = new Set(addedIds);
    expect(after.parts.some((p) => p.entityIds.some((id) => lines.has(id)))).toBe(false);
    expect(splitGapLinesDetected(after, lines)).toBe(true);
    expect(splitGapLinesDetected(open, lines)).toBe(false);
  });

  it('keeps the detection settings Undo puts back in step with the analysis key', () => {
    const profile = createDefaultSplitProfile();
    expect(Object.keys(JSON.parse(getSplitAnalysisProfileKey(profile))).sort()).toEqual([...SPLIT_ANALYSIS_PROFILE_FIELDS].sort());
  });

  it('compares Undo states regardless of key order and of empty versus missing lists', () => {
    const empty: SplitGapDialogState = { overrides: {}, partEdits: {} };
    expect(sameSplitGapDialogState(empty, { overrides: { mergedGroups: [], textAssignments: {}, frameIgnoreOverrides: undefined }, partEdits: {} })).toBe(true);
    expect(sameSplitGapDialogState(
      { overrides: { textAssignments: { a: 'p1', b: null } }, partEdits: { p1: { partName: 'X', quantity: 2 } } },
      { overrides: { textAssignments: { b: null, a: 'p1' } }, partEdits: { p1: { quantity: 2, partName: 'X' } } },
    )).toBe(true);
    expect(sameSplitGapDialogState(empty, { overrides: {}, partEdits: { p1: { partName: 'X' } } })).toBe(false);
    expect(sameSplitGapDialogState(empty, { overrides: { textAssignments: { a: null } }, partEdits: {} })).toBe(false);
    expect(sameSplitGapDialogState({ overrides: { mergedGroups: [['a', 'b']] }, partEdits: {} }, { overrides: { mergedGroups: [['b', 'a']] }, partEdits: {} })).toBe(false);
  });

  it('says when the open contour is a slot inside a closed plate (Opus R1)', () => {
    const doc = createBlankDocument('Slot', 'mm');
    addRect(doc, 0, 0, 200, 100);
    addLine(doc, 60, 40, 140, 40);
    doc.entities.push({ ...makeBaseProps(doc), id: createId(), type: 'arc', center: { x: 140, y: 50 }, radius: 10, startAngle: -Math.PI / 2, endAngle: Math.PI / 2 });
    addLine(doc, 140, 60, 60.2, 60);
    doc.entities.push({ ...makeBaseProps(doc), id: createId(), type: 'arc', center: { x: 60, y: 50 }, radius: 10, startAngle: Math.PI / 2, endAngle: Math.PI * 1.5 });
    const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
    expect(analysis.parts).toHaveLength(1);
    expect(analysis.parts[0].openOutline?.gaps.map((g) => g.length)).toEqual([expect.closeTo(0.2, 6)]);
    expect(analysis.parts[0].openOutline?.insideClosedOutline).toBe(true);
    const { doc: closed } = closeOutlineGaps(doc, analysis.parts[0].openOutline!.gaps);
    const after = analyzeSplitParts(closed, createDefaultSplitProfile());
    expect(after.parts).toHaveLength(1);
    expect(after.parts[0].holeCount).toBe(1);
    expect(after.parts[0].openOutline).toBeUndefined();
  });

  it('marks a plate outline gap as not inside a closed outline', () => {
    const { doc } = gapPlate(0.3);
    expect(analyzeSplitParts(doc, createDefaultSplitProfile()).parts.find((p) => p.openOutline)?.openOutline?.insideClosedOutline).toBe(false);
  });

  it('counts a merged-in part that lies inside the other part as a hole (B3)', () => {
    const { doc, hole } = gapPlate(1);
    const profile = createDefaultSplitProfile();
    const split = analyzeSplitParts(doc, profile);
    expect(split.parts).toHaveLength(2);
    const merged = analyzeSplitParts(doc, profile, { overrides: { mergedGroups: [split.parts.map((p) => p.id)] } });
    expect(merged.parts).toHaveLength(1);
    expect(merged.parts[0].entityIds).toContain(hole);
    expect(merged.parts[0].holeCount).toBe(exportOf(doc, merged).entities.filter((e) => e.type === 'circle').length);
    // The hole adds no material: the merged area is the plate's own (outline) area, as for an unsplit plate.
    expect(merged.parts[0].area).toBeCloseTo(Math.max(...split.parts.map((p) => p.area)), 6);
  });

  it('turns the grouped hole of a merged-in hole part into an island (B3)', () => {
    const doc = createBlankDocument('GroupedIsland', 'mm');
    addLine(doc, 1, 0, 200, 0);
    addLine(doc, 200, 0, 200, 100);
    addLine(doc, 200, 100, 0, 100);
    addLine(doc, 0, 100, 0, 0);
    addRect(doc, 60, 20, 80, 60);
    addRect(doc, 90, 40, 20, 20);
    const profile = createDefaultSplitProfile();
    const split = analyzeSplitParts(doc, profile);
    expect(split.parts).toHaveLength(2);
    expect(split.parts.map((p) => p.holeCount).sort()).toEqual([0, 1]);
    const merged = analyzeSplitParts(doc, profile, { overrides: { mergedGroups: [split.parts.map((p) => p.id)] } });
    expect(merged.parts).toHaveLength(1);
    expect(merged.parts[0].holeCount).toBe(1);
  });

  it('counts an island inside a merged-in hole as no hole (B3)', () => {
    const doc = createBlankDocument('Island', 'mm');
    addRect(doc, 0, 0, 200, 100);
    addRect(doc, 60, 20, 80, 60);
    addRect(doc, 90, 40, 20, 20);
    const profile = { ...createDefaultSplitProfile(), groupHoles: false };
    const split = analyzeSplitParts(doc, profile);
    expect(split.parts).toHaveLength(3);
    const merged = analyzeSplitParts(doc, profile, { overrides: { mergedGroups: [split.parts.map((p) => p.id)] } });
    expect(merged.parts).toHaveLength(1);
    expect(merged.parts[0].holeCount).toBe(1);
    expect(merged.parts[0].area).toBeCloseTo(20000, 6);
  });

  it('never counts merged-in open geometry (a bend line) as a hole (B3)', () => {
    const { doc } = gapPlate(1);
    addLine(doc, 150, 10, 150, 90);
    const profile = createDefaultSplitProfile();
    const split = analyzeSplitParts(doc, profile);
    expect(split.parts).toHaveLength(3);
    const merged = analyzeSplitParts(doc, profile, { overrides: { mergedGroups: [split.parts.map((p) => p.id)] } });
    expect(merged.parts).toHaveLength(1);
    expect(merged.parts[0].holeCount).toBe(exportOf(doc, merged).entities.filter((e) => e.type === 'circle').length);
  });

  it('never counts a merged-in contour that crosses a concave outline as a hole (B3)', () => {
    const doc = createBlankDocument('U outline', 'mm');
    doc.entities.push({
      ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 80, y: 100 },
        { x: 80, y: 20 }, { x: 20, y: 20 }, { x: 20, y: 100 }, { x: 0, y: 100 }],
    });
    addCircle(doc, 75, 60, 8);
    const profile = createDefaultSplitProfile();
    const split = analyzeSplitParts(doc, profile);
    expect(split.parts).toHaveLength(2);
    const merged = analyzeSplitParts(doc, profile, { overrides: { mergedGroups: [split.parts.map((p) => p.id)] } });
    expect(merged.parts[0].holeCount).toBe(0);
  });

  it.each(['plain', 'extra vertices where the rectangle crosses'])('never counts a merged-in contour through a narrow notch as a hole (%s, B3)', (variant) => {
    const doc = createBlankDocument('Notch', 'mm');
    const extra = variant !== 'plain';
    doc.entities.push({
      ...makeBaseProps(doc), id: createId(), type: 'polyline', closed: true,
      vertices: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 30, y: 100 },
        ...(extra ? [{ x: 30, y: 60 }, { x: 30, y: 40 }] : []),
        { x: 30, y: 20 }, { x: 20, y: 20 },
        ...(extra ? [{ x: 20, y: 40 }, { x: 20, y: 60 }] : []),
        { x: 20, y: 100 }, { x: 0, y: 100 }],
    });
    addRect(doc, 10, 40, 80, 20);
    const profile = { ...createDefaultSplitProfile(), groupHoles: false };
    const split = analyzeSplitParts(doc, profile);
    expect(split.parts).toHaveLength(2);
    const merged = analyzeSplitParts(doc, profile, { overrides: { mergedGroups: [split.parts.map((p) => p.id)] } });
    expect(merged.parts[0].holeCount).toBe(0);
  });

  it('keeps adding the hole counts of side-by-side merged parts (B3)', () => {
    const doc = createBlankDocument('Side by side', 'mm');
    addRect(doc, 0, 0, 100, 100);
    addCircle(doc, 50, 50, 10);
    addRect(doc, 200, 0, 100, 100);
    addCircle(doc, 250, 50, 10);
    const profile = createDefaultSplitProfile();
    const split = analyzeSplitParts(doc, profile);
    expect(split.parts).toHaveLength(2);
    const merged = analyzeSplitParts(doc, profile, { overrides: { mergedGroups: [split.parts.map((p) => p.id)] } });
    expect(merged.parts[0].holeCount).toBe(2);
  });
});

describe('Split Parts: merging parts keeps every other part\'s labels (integration user-test R1)', () => {
  // A wide plate (A) and a small part (B) far apart: their merged box covers a flat bar (C) and its stacked label.
  const build = () => {
    const doc = createBlankDocument('MergeKeepsLabels', 'mm');
    addRect(doc, 0, 0, 1000, 300, 'CUT');
    addText(doc, 20, 320, '3 stk pl 12', 'TEXT', 12);
    addText(doc, 20, 302, 'Hardox 400', 'TEXT', 12);
    addRect(doc, 0, 600, 300, 200, 'CUT');
    addText(doc, 20, 820, '6 stk pl 10 mm', 'TEXT', 12);
    addText(doc, 20, 802, 'S235', 'TEXT', 12);
    addRect(doc, 500, 500, 500, 60, 'CUT');
    const top = addText(doc, 520, 590, '3 stk Flad 15x75x685', 'TEXT', 12);
    const bottom = addText(doc, 520, 572, 'S355', 'TEXT', 12);
    return { doc, top, bottom };
  };
  const partOf = (res: ReturnType<typeof analyzeSplitParts>, textId: string) =>
    res.parts.find((p) => p.textIds.includes(textId))?.id ?? null;

  it('the flat bar keeps both label lines when the two other parts are merged', () => {
    const { doc, top, bottom } = build();
    const profile = createDefaultSplitProfile();
    const before = analyzeSplitParts(doc, profile);
    expect(before.parts.length).toBe(3);
    const bar = partOf(before, top);
    expect(bar).not.toBeNull();
    expect(partOf(before, bottom)).toBe(bar);
    const others = before.parts.filter((p) => p.id !== bar).map((p) => p.id);
    const mergedId = `merged-${others.join('+')}`;
    const after = analyzeSplitParts(doc, profile, {
      overrides: { ...remapOverridesAfterMerge({}, others, mergedId), mergedGroups: [others] },
    });
    expect(after.parts.length).toBe(2);
    expect(partOf(after, top)).toBe(bar);
    expect(partOf(after, bottom)).toBe(bar);
    const merged = after.parts.find((p) => p.mergedFromIds?.length === 2)!;
    expect(merged.textIds.length).toBe(4);
    const barPart = after.parts.find((p) => p.id === bar)!;
    expect(barPart.parsed.quantity).toBe(3);
    expect(barPart.parsed.material).toBe('S355');
  });

  it('a manual text assignment still wins over the pre-merge assignment', () => {
    const { doc, top } = build();
    const profile = createDefaultSplitProfile();
    const before = analyzeSplitParts(doc, profile);
    const bar = partOf(before, top);
    const others = before.parts.filter((p) => p.id !== bar).map((p) => p.id);
    const mergedId = `merged-${others.join('+')}`;
    const after = analyzeSplitParts(doc, profile, {
      overrides: { textAssignments: { [top]: mergedId }, mergedGroups: [others] },
    });
    expect(partOf(after, top)).toBe(mergedId);
    expect(after.texts.find((t) => t.id === top)?.matchReason).toBe('manual');
  });
});

describe('Split Parts: a merge may claim a label no part had (council R1)', () => {
  it('an unclaimed label between two fragments goes to the merged part; other parts keep theirs', () => {
    const doc = createBlankDocument('MergeClaimsFreeLabel', 'mm');
    addRect(doc, 0, 0, 100, 100, 'CUT');
    addRect(doc, 300, 0, 100, 100, 'CUT');
    const free = addText(doc, 170, 300, '2 stk pl 8', 'TEXT', 12);
    addRect(doc, 0, 600, 100, 100, 'CUT');
    const own = addText(doc, 10, 720, '1 stk pl 5', 'TEXT', 12);
    const profile = createDefaultSplitProfile();
    const before = analyzeSplitParts(doc, profile);
    expect(before.parts.length).toBe(3);
    expect(before.parts.some((p) => p.textIds.includes(free))).toBe(false);
    const ownPart = before.parts.find((p) => p.textIds.includes(own))!.id;
    const fragments = before.parts.filter((p) => p.id !== ownPart).map((p) => p.id);
    const after = analyzeSplitParts(doc, profile, { overrides: { mergedGroups: [fragments] } });
    const merged = after.parts.find((p) => p.mergedFromIds?.length === 2)!;
    expect(after.parts.find((p) => p.id === ownPart)!.textIds).toEqual([own]);
    expect(merged.textIds).toContain(free);
  });
});
