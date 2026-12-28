/**
 * "From open tabs" never nests the parts of an earlier nesting again (K2, punkt 1): a sheet file from the Nesting
 * Studio that is open in a tab, or a nested drawing saved without the nest tags, adds its parts unticked with the
 * reason. The drawing's own parts, an added file and an ordinary open drawing keep every part ticked.
 */
import { describe, expect, it } from 'vitest';
import { createBlankDocument, createId, makeBaseProps, type CadDocument, type CadEntity, type PolylineEntity } from '@core/index';
import { parseDxf, writeDxf } from '@dxf/index';
import { buildSheetLocalExportDocument, nestParts2D } from './nestingEngine';
import { buildCompositeNestDocument, type NestExternalSource } from './nestingBatch';
import { earlierNestParts, isEarlierNestSheetFile, keptNestPartCount } from './nestEarlierSheets';

const OPTS = {
  groupHoles: true,
  attachMarkings: true,
  autoChainOpenContours: true,
  resolveBlocks: true,
  excludeNonCuttingLayers: true,
  layerChoices: {},
  undecidedLayers: 'mark' as const,
};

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
function circle(doc: CadDocument, cx: number, cy: number, r: number, layer = 'CUT'): CadEntity {
  return { ...makeBaseProps(doc), id: createId(), layer, type: 'circle', center: { x: cx, y: cy }, radius: r };
}

/** Three parts (one with a hole) in their own drawing. */
function partsDrawing(): CadDocument {
  const doc = createBlankDocument('plates', 'mm');
  doc.layers.push({ ...doc.layers[0], name: 'CUT' });
  doc.entities.push(rect(doc, 0, 0, 160, 110), circle(doc, 80, 55, 18), rect(doc, 200, 0, 130, 100), rect(doc, 400, 0, 150, 75));
  return doc;
}

function nested(doc: CadDocument) {
  const res = nestParts2D(doc, doc.entities.map((e) => e.id), {
    sheetWidth: 600,
    sheetHeight: 400,
    spacing: 5,
    sheetMargin: 5,
    drawSheetFrames: true,
    drawSheetLabels: false,
    quality: 'fast',
    // Beside the drawing, as the Nesting Studio places it.
    origin: { x: 800, y: 0 },
  });
  expect(res.placedCount).toBe(3);
  return res;
}

/** The sheet file as the Studio exports it with its default options (no sheet edge, no labels), opened again. */
function sheetFile(opts: { includeFrames?: boolean; includeLabels?: boolean } = {}, fileName = 'plates_nested_sheet_1.dxf'): CadDocument {
  const doc = partsDrawing();
  const built = buildSheetLocalExportDocument(doc, nested(doc), 0, { includeFrames: false, includeLabels: false, ...opts })!;
  return parseDxf(writeDxf(built.exportDoc), fileName);
}

function withoutPlacementData(doc: CadDocument): CadDocument {
  return { ...doc, entities: doc.entities.map(e => ({ ...e, nestCopy: undefined, nestedOutput: undefined })) };
}

function tab(doc: CadDocument, fileName: string, kind: 'tab' | 'file' = 'tab', sourceId = 'tab-1'): NestExternalSource {
  return { sourceId, tabId: kind === 'tab' ? `t-${sourceId}` : undefined, fileName, kind, doc, originalUnits: doc.settings.units };
}

/** The drawing the Studio was opened in: an L-shaped remnant only. */
function remnantDrawing(): CadDocument {
  const doc = createBlankDocument('remnant', 'mm');
  doc.entities.push({
    ...makeBaseProps(doc),
    id: createId(),
    type: 'polyline',
    closed: true,
    vertices: [
      { x: 0, y: 0 },
      { x: 520, y: 0 },
      { x: 520, y: 210 },
      { x: 300, y: 210 },
      { x: 300, y: 360 },
      { x: 0, y: 360 },
    ],
  });
  return doc;
}

function run(base: CadDocument, sources: NestExternalSource[]) {
  const comp = buildCompositeNestDocument(base, base.entities.map((e) => e.id), true, sources, OPTS);
  const off = earlierNestParts(comp.parts, sources);
  const bySource = (sid: string) => comp.parts.filter((p) => comp.partMetaById.get(p.id)?.sourceId === sid);
  return { comp, off, bySource };
}

describe('From open tabs and earlier nestings', () => {
  it('reproduces K2: a tagged sheet in a tab reports earlier placements without adding them again', () => {
    const exported = sheetFile();
    expect(isEarlierNestSheetFile(tab(exported, 'plates_nested_sheet_1.dxf'))).toBe(true);
    const sources = [tab(partsDrawing(), 'plates.dxf', 'tab', 'tab-1'), tab(exported, 'plates_nested_sheet_1.dxf', 'tab', 'tab-2')];
    const { off, bySource } = run(remnantDrawing(), sources);
    expect(bySource('tab-2')).toHaveLength(0);
    expect(keptNestPartCount(exported)).toBe(3);
    // The parts drawing and the drawing itself stay as they are.
    expect(bySource('tab-1')).toHaveLength(3);
    for (const p of [...bySource('tab-1'), ...bySource('drawing')]) expect(off.has(p.id)).toBe(false);
  });

  it('recognises a renamed sheet file by its NEST_SHEET edge or NEST_LABELS, for each material and the all-sheets file', () => {
    for (const name of ['plates_S235_nested_sheet_3.dxf', 'plates_nested_all_sheets.dxf', 'plates_nested_sheet_1_2.dxf', 'PLATES_NESTED_SHEET_1.DWG']) {
      expect(isEarlierNestSheetFile({ fileName: name, doc: createBlankDocument('x', 'mm') }), name).toBe(true);
    }
    for (const opts of [{ includeFrames: true }, { includeLabels: true }]) {
      const doc = sheetFile(opts, 'order 4711.dxf');
      const source = tab(doc, 'order 4711.dxf');
      expect(isEarlierNestSheetFile(source)).toBe(true);
      expect(run(remnantDrawing(), [source]).bySource('tab-1')).toHaveLength(0);
      expect(keptNestPartCount(doc)).toBe(3);
      // A file from an older writer can still be recognised by its frame or labels alone.
      const legacy = withoutPlacementData(doc);
      const { off, bySource } = run(remnantDrawing(), [tab(legacy, 'order 4711.dxf')]);
      expect(bySource('tab-1')).toHaveLength(3);
      expect(bySource('tab-1').every((p) => off.get(p.id) === 'sheet-file')).toBe(true);
    }
  });

  it('keeps an ordinary drawing and names that only look similar ticked', () => {
    for (const name of ['nested_parts.dxf', 'sheet_1.dxf', 'plates_nesting_sheet.dxf', 'plates_nested.dxf']) {
      expect(isEarlierNestSheetFile({ fileName: name, doc: createBlankDocument('x', 'mm') }), name).toBe(false);
    }
    // A renamed sheet file without its edge or labels is just a drawing: nothing tells it apart, so nothing is guessed.
    const { off } = run(remnantDrawing(), [tab(withoutPlacementData(sheetFile({}, 'order 4711.dxf')), 'order 4711.dxf')]);
    expect(off.size).toBe(0);
  });

  it('a nested drawing saved without nest tags: the copies on its sheets start unticked, the originals stay ticked', () => {
    const doc = partsDrawing();
    const res = nested(doc);
    const untagged: CadDocument = { ...res.doc, entities: res.doc.entities.map((e) => ({ ...e, nestCopy: undefined })) };
    const reopened = parseDxf(writeDxf(untagged), 'plates.dxf');
    const { off, bySource } = run(remnantDrawing(), [tab(reopened, 'plates.dxf')]);
    const parts = bySource('tab-1');
    expect(parts).toHaveLength(6);
    expect(parts.filter((p) => off.get(p.id) === 'on-sheet')).toHaveLength(3);
    expect(parts.filter((p) => !off.has(p.id))).toHaveLength(3);
  });

  it('a nested drawing that keeps its nest tags adds only its originals, all ticked', () => {
    const doc = partsDrawing();
    const res = nested(doc);
    const { off, bySource } = run(remnantDrawing(), [tab(res.doc, 'plates.dxf')]);
    expect(bySource('tab-1')).toHaveLength(3);
    expect(off.size).toBe(0);
  });

  it('Add files skips tagged placements but keeps untagged parts ticked', () => {
    const doc = sheetFile();
    const source = tab(doc, 'plates_nested_sheet_1.dxf', 'file');
    expect(run(remnantDrawing(), [source]).bySource('tab-1')).toHaveLength(0);
    expect(keptNestPartCount(doc)).toBe(3);
    const { off, bySource } = run(remnantDrawing(), [{ ...source, doc: withoutPlacementData(doc) }]);
    expect(bySource('tab-1')).toHaveLength(3);
    expect(off.size).toBe(0);
  });

  it('a sheet file whose parts keep their nest data gives no parts again, and is named as an earlier nesting', () => {
    // A sheet DXF that keeps each part's nest tag when it is opened again (sheet origins kept across DXF and DWG).
    const exported = sheetFile();
    // The plate with its bolt hole is one placed part, written as two objects.
    let n = 0;
    exported.entities = exported.entities.map((e) => {
      if (e.layer !== 'CUT') return e;
      const place = e.type === 'circle' ? 0 : n++;
      return { ...e, nestCopy: { run: 'run-1', role: 'part' as const, sheet: 0, place } };
    }) as CadEntity[];
    const source = tab(exported, 'plates_nested_sheet_1.dxf', 'tab', 'tab-2');
    const { bySource } = run(remnantDrawing(), [tab(partsDrawing(), 'plates.dxf', 'tab', 'tab-1'), source]);
    expect(bySource('tab-2')).toHaveLength(0);
    expect(isEarlierNestSheetFile(source)).toBe(true);
    expect(keptNestPartCount(source.doc)).toBe(3);
    expect(keptNestPartCount(partsDrawing())).toBe(0);
  });
});
