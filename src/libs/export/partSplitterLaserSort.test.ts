import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createId,
  makeBaseProps,
  type CadDocument,
  type DimensionEntity,
  type LineEntity,
  type LinetypeName,
  type PolylineEntity,
} from '@core/index';
import {
  analyzeSplitParts,
  buildSplitPartsExportBatch,
  createDefaultSplitProfile,
} from './partSplitter';

function addRect(doc: CadDocument, x: number, y: number, w: number, h: number, layer = '0'): string {
  const id = createId();
  const poly: PolylineEntity = {
    ...makeBaseProps(doc),
    id,
    type: 'polyline',
    layer,
    closed: true,
    vertices: [
      { x, y },
      { x: x + w, y },
      { x: x + w, y: y + h },
      { x, y: y + h },
    ],
  };
  doc.entities.push(poly);
  return id;
}

function addLine(doc: CadDocument, x1: number, y1: number, x2: number, y2: number, layer = '0', linetype: LinetypeName = 'BYLAYER'): string {
  const id = createId();
  const line: LineEntity = {
    ...makeBaseProps(doc),
    id,
    type: 'line',
    layer,
    linetype,
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
  };
  doc.entities.push(line);
  return id;
}

function addCircle(doc: CadDocument, cx: number, cy: number, r: number, layer = '0'): string {
  const id = createId();
  doc.entities.push({
    ...makeBaseProps(doc),
    id,
    type: 'circle',
    layer,
    center: { x: cx, y: cy },
    radius: r,
  });
  return id;
}

function addText(doc: CadDocument, x: number, y: number, text: string, layer = 'TEXT', height = 5): string {
  const id = createId();
  doc.entities.push({
    ...makeBaseProps(doc),
    id,
    type: 'text',
    layer,
    position: { x, y },
    text,
    height,
    rotation: 0,
    align: 'left',
  });
  return id;
}

function addDim(doc: CadDocument, x1: number, y1: number, x2: number, y2: number, layer = 'DIMENSIONS'): string {
  const id = createId();
  const dim: DimensionEntity = {
    ...makeBaseProps(doc),
    id,
    type: 'dimension',
    dimType: 'linear',
    layer,
    p1: { x: x1, y: y1 },
    p2: { x: x2, y: y2 },
    textPos: { x: (x1 + x2) / 2, y: Math.max(y1, y2) + 12 },
  };
  doc.entities.push(dim);
  return id;
}

/**
 * Customer shop drawing matching gns-preview-status-01 fund 2:
 * - 600x400 drawing frame + multi-cell title block (including a cell with no title-field keyword!)
 * - 3 real parts (POS 1 with edge-to-edge bend line & hole, POS 2 with hole, POS 3 with hole)
 * - Loose dimension lines on DIM + real DIMENSION entity
 * - Optional title block as lines OR as an INSERT block
 */
function buildCustomerShopSheet(opts: {
  frameLayer?: string;
  titleAsBlock?: boolean;
  withHoles?: boolean;
  splitOutlineAtBend?: boolean;
} = {}): CadDocument {
  const frameLayer = opts.frameLayer ?? 'TITLE';
  const withHoles = opts.withHoles ?? true;
  const doc = createBlankDocument('CustomerSheet', 'mm');

  // Outer 600x400 sheet frame
  addRect(doc, 0, 0, 600, 400, frameLayer);

  // Title block in bottom-right corner: 2 cells — right cell has "Kunde"/"Skala", left cell has only "Rev A" / blank
  if (opts.titleAsBlock) {
    doc.blocks.TEGNINGSHOVED = {
      name: 'TEGNINGSHOVED',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...makeBaseProps(doc),
          id: createId(),
          type: 'polyline',
          layer: frameLayer,
          closed: true,
          vertices: [{ x: 0, y: 0 }, { x: 180, y: 0 }, { x: 180, y: 60 }, { x: 0, y: 60 }],
        },
        {
          ...makeBaseProps(doc),
          id: createId(),
          type: 'polyline',
          layer: frameLayer,
          closed: true,
          vertices: [{ x: 0, y: 0 }, { x: 70, y: 0 }, { x: 70, y: 60 }, { x: 0, y: 60 }],
        },
        {
          ...makeBaseProps(doc),
          id: createId(),
          type: 'text',
          layer: frameLayer,
          position: { x: 80, y: 36 },
          text: 'Kunde: Nordisk Metal A/S',
          height: 5,
          rotation: 0,
          align: 'left',
        },
        {
          ...makeBaseProps(doc),
          id: createId(),
          type: 'text',
          layer: frameLayer,
          position: { x: 80, y: 14 },
          text: 'Skala 1:1',
          height: 5,
          rotation: 0,
          align: 'left',
        },
        {
          ...makeBaseProps(doc),
          id: createId(),
          type: 'text',
          layer: frameLayer,
          position: { x: 10, y: 24 },
          text: 'A3',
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
      layer: frameLayer,
      blockName: 'TEGNINGSHOVED',
      position: { x: 420, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    });
  } else {
    // Subdivided title block as closed cells + divider lines, where cell 1 has only "A3" (no title keyword)
    addRect(doc, 420, 0, 180, 60, frameLayer);
    addRect(doc, 420, 0, 70, 60, frameLayer); // Extra cell with no title-field keyword -> previously became Part_05_1x.dxf!
    addLine(doc, 490, 30, 600, 30, frameLayer);
    addText(doc, 498, 40, 'Kunde: Nordisk Metal A/S', frameLayer, 5);
    addText(doc, 498, 12, 'Skala 1:1', frameLayer, 5);
    addText(doc, 430, 25, 'A3', frameLayer, 5);
  }

  // POS 1: 120x80 plate at (40, 240), with a bend line spanning edge-to-edge on BEND
  if (opts.splitOutlineAtBend) {
    // 6 segments meeting the bend line at x=100 (T-junction on top & bottom edges!)
    addLine(doc, 40, 240, 100, 240, '0');
    addLine(doc, 100, 240, 160, 240, '0');
    addLine(doc, 160, 240, 160, 320, '0');
    addLine(doc, 160, 320, 100, 320, '0');
    addLine(doc, 100, 320, 40, 320, '0');
    addLine(doc, 40, 320, 40, 240, '0');
  } else {
    addRect(doc, 40, 240, 120, 80, '0');
  }
  addLine(doc, 100, 240, 100, 320, 'BEND', 'DASHED');
  if (withHoles) addCircle(doc, 70, 280, 8, '0');
  addText(doc, 45, 224, 'POS 1 S235 3mm 4 stk', 'TEXT', 5);

  // Loose dimension lines on layer DIM above POS 1 (previously became fake part 120_1x.dxf!)
  addLine(doc, 40, 324, 40, 342, 'DIM');
  addLine(doc, 160, 324, 160, 342, 'DIM');
  addLine(doc, 40, 336, 160, 336, 'DIM');
  addText(doc, 92, 340, '120', 'DIM', 4);

  // Real DIMENSION entity on POS 2
  addRect(doc, 220, 240, 100, 70, '0');
  if (withHoles) addCircle(doc, 270, 275, 10, '0');
  addText(doc, 225, 224, 'POS 2 S235 3mm 2 stk', 'TEXT', 5);
  addDim(doc, 220, 310, 320, 310, 'DIMENSIONS');

  // POS 3: 90x60 plate at (40, 80)
  addRect(doc, 40, 80, 90, 60, '0');
  if (withHoles) addCircle(doc, 85, 110, 6, '0');
  addText(doc, 45, 64, 'POS 3 AISI304 2mm 6 stk', 'TEXT', 5);

  return doc;
}

describe('opdel-emner-ramme-03 Item 1: Split Parts reuses Laser Clean sorting', () => {
  it('filters out TITLE-layer frame, empty title-block cells, loose DIM lines, real DIMENSIONs, and keeps bend line from splitting POS 1', () => {
    const doc = buildCustomerShopSheet({ frameLayer: 'TITLE', titleAsBlock: false, withHoles: true, splitOutlineAtBend: true });
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);

    expect(analysis.parts).toHaveLength(3);
    const names = analysis.parts.map((p) => p.parsed.partName).sort();
    expect(names).toEqual(['1', '2', '3']);
    // POS 1 must be ONE intact 120x80 part with 1 hole (NOT split in two at the bend line!)
    const pos1 = analysis.parts.find((p) => p.parsed.partName === '1')!;
    expect(pos1.width).toBeCloseTo(120, 1);
    expect(pos1.height).toBeCloseTo(80, 1);
    expect(pos1.holeCount).toBe(1);

    // Filtered-out summary must explicitly report what was sorted out (never silent!)
    const cats = new Set(analysis.filteredOut.map((f) => f.category));
    expect(cats.has('frame') || cats.has('titleblock')).toBe(true);
    expect(cats.has('dimension')).toBe(true);

    // Export batch must have exactly 3 real part files
    const batch = buildSplitPartsExportBatch(doc, analysis, profile);
    expect(batch.artifacts).toHaveLength(3);
  });

  it('filters out drawing frame & multi-cell title block even when drawn on layer 0 (geometry detection from Laser Clean)', () => {
    const doc = buildCustomerShopSheet({ frameLayer: '0', titleAsBlock: false, withHoles: true });
    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);

    expect(analysis.parts).toHaveLength(3);
    expect(analysis.parts.every((p) => p.holeCount === 1)).toBe(true);
    expect(analysis.filteredOut.some((f) => f.category === 'frame' || f.category === 'titleblock')).toBe(true);
    expect(analysis.filteredOut.some((f) => f.category === 'dimension')).toBe(true);
  });

  it('filters out title block inserted as a BLOCK (TEGNINGSHOVED) and works for frames both with and without holes', () => {
    for (const withHoles of [true, false]) {
      const doc = buildCustomerShopSheet({ frameLayer: 'TITLE', titleAsBlock: true, withHoles });
      const profile = createDefaultSplitProfile();
      const analysis = analyzeSplitParts(doc, profile);

      expect(analysis.parts, `withHoles=${withHoles}`).toHaveLength(3);
      expect(analysis.parts.every((p) => p.holeCount === (withHoles ? 1 : 0))).toBe(true);
      expect(analysis.filteredOut.some((f) => f.category === 'titleblock')).toBe(true);
    }
  });

  it('leaves an ordinary drawing without a frame, dimensions, or non-cutting layers completely unchanged', () => {
    const doc = createBlankDocument('PlainParts', 'mm');
    const p1 = addRect(doc, 0, 0, 100, 60, '0');
    const h1 = addCircle(doc, 50, 30, 8, '0');
    addText(doc, 5, -14, 'POS 1 S235 4mm 2 stk', 'TEXT', 5);
    const p2 = addRect(doc, 160, 0, 80, 50, '0');
    addText(doc, 165, -14, 'POS 2 AISI304 2mm 5 stk', 'TEXT', 5);

    const profile = createDefaultSplitProfile();
    const analysis = analyzeSplitParts(doc, profile);

    expect(analysis.parts).toHaveLength(2);
    expect(analysis.frames).toHaveLength(0);
    expect(analysis.filteredOut).toEqual([]);
    expect(analysis.parts[0].entityIds.sort()).toEqual([p1, h1].sort());
    expect(analysis.parts[1].entityIds).toEqual([p2]);
  });

  it('sorts out stray bend lines outside parts without dropping real parts, and reports them in filteredOut', () => {
    const doc = createBlankDocument('StrayBend', 'mm');
    addRect(doc, 0, 0, 100, 60, '0');
    addText(doc, 5, -14, 'POS 1 S235 3mm 1 stk', 'TEXT', 5);
    // Stray bend line legend outside any part
    addLine(doc, 150, 10, 210, 10, 'BEND', 'DASHED');

    const analysis = analyzeSplitParts(doc, createDefaultSplitProfile());
    expect(analysis.parts).toHaveLength(1);
    expect(analysis.filteredOut.some((f) => f.category === 'bend' && f.entityCount >= 1)).toBe(true);
  });
});
