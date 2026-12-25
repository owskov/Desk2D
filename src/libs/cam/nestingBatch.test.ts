import { describe, expect, it } from 'vitest';
import { createBlankDocument, makeBaseProps, type CadDocument, type PolylineEntity } from '@core/index';
import { parseDxfWithStats } from '@dxf/index';
import { dxfDeclaresExplicitUnits } from '../../components/nestingFileLoader';
import {
  buildCompositeNestDocument,
  buildSheetLocalExportDocument,
  disambiguateSourceFileName,
  exportDocumentToGcode,
  NEST_MAX_PART_QTY,
  nestParts2D,
  parseRotationToken,
  parseSpreadsheetPaste,
  parseStrictQtyToken,
  prepareAppliedNestEntitiesAndLayers,
  resolveBomPasteRowTargets,
  resolvePartRotationOverrideAngles,
  sanitizeNestedLayerName,
  type NestExternalSource,
} from './index';

function makeRectDoc(
  name: string,
  w: number,
  h: number,
  units: CadDocument['settings']['units'] = 'mm',
  id = 'rect-1',
  x0 = 0,
  y0 = 0,
  layer = '0',
): CadDocument {
  const doc = createBlankDocument(name);
  doc.settings.units = units;
  if (layer !== '0' && !doc.layers.some((l) => l.name.toLowerCase() === layer.toLowerCase())) {
    doc.layers.push({
      name: layer,
      color: '#38bdf8',
      visible: true,
      locked: false,
      frozen: false,
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      printable: true,
    });
  }
  const poly: PolylineEntity = {
    ...makeBaseProps(doc),
    id,
    layer,
    type: 'polyline',
    closed: true,
    vertices: [
      { x: x0, y: y0 },
      { x: x0 + w, y: y0 },
      { x: x0 + w, y: y0 + h },
      { x: x0, y: y0 + h },
    ],
  };
  doc.entities = [poly];
  return doc;
}

describe('nestingBatch — multi-file ingestion & spreadsheet helpers', () => {
  it('isolates overlapping (0,0) external files into disjoint lanes so smaller files are NEVER swallowed as holes', () => {
    const base = createBlankDocument('Blank');
    const bigFile = makeRectDoc('big.dxf', 200, 200, 'mm', 'e1', 0, 0);
    const smallFile = makeRectDoc('small.dxf', 50, 50, 'mm', 'e1', 25, 25);

    const sources: NestExternalSource[] = [
      { sourceId: 'f1', fileName: 'big.dxf', kind: 'file', doc: bigFile, originalUnits: 'mm' },
      { sourceId: 'f2', fileName: 'small.dxf', kind: 'file', doc: smallFile, originalUnits: 'mm' },
    ];

    const built = buildCompositeNestDocument(base, [], false, sources, {
      groupHoles: true,
      autoChainOpenContours: true,
      resolveBlocks: true,
      excludeNonCuttingLayers: true,
    });

    expect(built.parts).toHaveLength(2);
    expect(built.parts.map((p) => p.label)).toEqual(['big.dxf', 'small.dxf']);
    expect(built.parts[0].holes).toHaveLength(0);
    expect(built.parts[1].holes).toHaveLength(0);
    expect(built.parts[0].width).toBeCloseTo(200, 2);
    expect(built.parts[1].width).toBeCloseTo(50, 2);
  });

  it('enforces hard source boundaries for hole grouping AND open-line chaining even on offset drawings or hidden base contours', () => {
    // Base drawing has a huge hidden contour far from origin AND a normal visible contour
    const base = createBlankDocument('OffsetBase');
    base.layers.push({
      name: 'HIDDEN_REF',
      color: '#94a3b8',
      visible: false,
      locked: false,
      frozen: false,
      linetype: 'CONTINUOUS',
      lineweight: 0.25,
      printable: true,
    });
    base.entities = [
      {
        ...makeBaseProps(base),
        id: 'base-hidden',
        layer: 'HIDDEN_REF',
        type: 'polyline',
        closed: true,
        vertices: [
          { x: 5000, y: 0 },
          { x: 9000, y: 0 },
          { x: 9000, y: 4000 },
          { x: 5000, y: 4000 },
        ],
      },
      // Open L-shape in base drawing
      { ...makeBaseProps(base), id: 'base-l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 100, y: 0 } },
      { ...makeBaseProps(base), id: 'base-l2', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 100, y: 100 } },
    ];

    // External file 1 has the complementary open L-shape at identical coords -> MUST NOT chain with base!
    const extOpen = createBlankDocument('ext-open.dxf');
    extOpen.entities = [
      { ...makeBaseProps(extOpen), id: 'e1', type: 'line', p1: { x: 100, y: 100 }, p2: { x: 0, y: 100 } },
      { ...makeBaseProps(extOpen), id: 'e2', type: 'line', p1: { x: 0, y: 100 }, p2: { x: 0, y: 0 } },
    ];
    // External file 2 is a 100x100 plate -> MUST NOT become a hole inside base-hidden even when excludeNonCuttingLayers=false!
    const extSmall = makeRectDoc('small_ext.dxf', 100, 100, 'mm', 's1', 5500, 500);

    const built = buildCompositeNestDocument(
      base,
      base.entities.map((e) => e.id),
      true,
      [
        { sourceId: 'f1', fileName: 'ext-open.dxf', kind: 'file', doc: extOpen, originalUnits: 'mm' },
        { sourceId: 'f2', fileName: 'small_ext.dxf', kind: 'file', doc: extSmall, originalUnits: 'mm' },
      ],
      {
        groupHoles: true,
        autoChainOpenContours: true,
        resolveBlocks: true,
        excludeNonCuttingLayers: false,
      },
    );

    // Base hidden big rect + extSmall rect = 2 independent parts (0 holes, open lines never stitched across sources!)
    expect(built.parts).toHaveLength(2);
    expect(built.parts.every((p) => p.holes.length === 0)).toBe(true);
    expect(built.parts.some((p) => p.label === 'small_ext.dxf')).toBe(true);
    expect(built.activeDocEntityIds.has('base-hidden')).toBe(true);
    expect(built.activeDocEntityIds.size).toBe(3);
  });

  it('still preserves real interior bolt holes INSIDE a single external file while isolating across files', () => {
    const base = createBlankDocument('Blank');
    const flange = makeRectDoc('flange.dxf', 120, 120, 'mm', 'outer', 0, 0);
    flange.entities.push({
      ...makeBaseProps(flange),
      id: 'hole-1',
      type: 'circle',
      center: { x: 60, y: 60 },
      radius: 15,
    });
    const washer = makeRectDoc('washer.dxf', 40, 40, 'mm', 'outer', 40, 40);

    const built = buildCompositeNestDocument(
      base,
      [],
      false,
      [
        { sourceId: 'f1', fileName: 'flange.dxf', kind: 'file', doc: flange, originalUnits: 'mm' },
        { sourceId: 'f2', fileName: 'washer.dxf', kind: 'file', doc: washer, originalUnits: 'mm' },
      ],
      { groupHoles: true, autoChainOpenContours: true, resolveBlocks: true, excludeNonCuttingLayers: true },
    );

    expect(built.parts).toHaveLength(2);
    const flangePart = built.parts.find((p) => p.label === 'flange.dxf')!;
    const washerPart = built.parts.find((p) => p.label === 'washer.dxf')!;
    expect(flangePart.holes).toHaveLength(1);
    expect(washerPart.holes).toHaveLength(0);
  });

  it('namespaces colliding block names across separate files so two files with block "PLATE" keep their own sizes', () => {
    const base = createBlankDocument('Blank');
    const makeBlockDoc = (fileName: string, w: number, h: number) => {
      const d = createBlankDocument(fileName);
      d.blocks['PLATE'] = {
        name: 'PLATE',
        basePoint: { x: 0, y: 0 },
        entities: [
          {
            ...makeBaseProps(d),
            id: 'b-poly',
            type: 'polyline',
            closed: true,
            vertices: [
              { x: 0, y: 0 },
              { x: w, y: 0 },
              { x: w, y: h },
              { x: 0, y: h },
            ],
          },
        ],
      };
      d.entities = [
        {
          ...makeBaseProps(d),
          id: 'ins',
          type: 'insert',
          blockName: 'PLATE',
          position: { x: 0, y: 0 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
        },
      ];
      return d;
    };

    const built = buildCompositeNestDocument(
      base,
      [],
      false,
      [
        { sourceId: 'f1', fileName: 'plate_small.dxf', kind: 'file', doc: makeBlockDoc('plate_small.dxf', 80, 40), originalUnits: 'mm' },
        { sourceId: 'f2', fileName: 'plate_large.dxf', kind: 'file', doc: makeBlockDoc('plate_large.dxf', 240, 120), originalUnits: 'mm' },
      ],
      { groupHoles: true, autoChainOpenContours: true, resolveBlocks: true, excludeNonCuttingLayers: true },
    );

    expect(built.parts).toHaveLength(2);
    expect(built.parts[0].label).toBe('plate_small.dxf');
    expect(built.parts[0].width).toBeCloseTo(80, 2);
    expect(built.parts[1].label).toBe('plate_large.dxf');
    expect(built.parts[1].width).toBeCloseTo(240, 2);
  });

  it('converts external file units cleanly (in -> mm) including INSERT blocks without double-scaling', () => {
    const base = createBlankDocument('SheetMM');
    base.settings.units = 'mm';

    const inchDoc = createBlankDocument('bracket_in.dxf');
    inchDoc.settings.units = 'in';
    inchDoc.blocks['PART_BLK'] = {
      name: 'PART_BLK',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...makeBaseProps(inchDoc),
          id: 'blk-rect',
          type: 'polyline',
          closed: true,
          vertices: [
            { x: 0, y: 0 },
            { x: 4, y: 0 },
            { x: 4, y: 2 },
            { x: 0, y: 2 },
          ],
        },
      ],
    };
    inchDoc.entities = [
      {
        ...makeBaseProps(inchDoc),
        id: 'ins-1',
        type: 'insert',
        blockName: 'PART_BLK',
        position: { x: 0, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
      },
    ];

    const built = buildCompositeNestDocument(
      base,
      [],
      false,
      [{ sourceId: 'f1', fileName: 'bracket_in.dxf', kind: 'file', doc: inchDoc, originalUnits: 'in' }],
      { groupHoles: true, autoChainOpenContours: true, resolveBlocks: true, excludeNonCuttingLayers: true },
    );

    expect(built.parts).toHaveLength(1);
    expect(built.parts[0].width).toBeCloseTo(4 * 25.4, 2);
    expect(built.parts[0].height).toBeCloseTo(2 * 25.4, 2);
    expect(built.partMetaById.get(built.parts[0].id)?.unitConvertedFrom).toBe('in');
  });

  it('sanitizes colliding non-printable/hidden layers across Export DXF, Export G-Code, and Apply without mutating existing layer flags', () => {
    const base = makeRectDoc('Base', 100, 60, 'mm', 'base-part', 0, 0, '0');
    // Add colliding non-printable CUT layer AND hidden NESTED layer in baseDoc
    base.layers.push(
      {
        name: 'CUT',
        color: '#ef4444',
        visible: true,
        locked: false,
        frozen: false,
        linetype: 'CONTINUOUS',
        lineweight: 0.25,
        printable: false,
      },
      {
        name: 'NESTED',
        color: '#38bdf8',
        visible: false,
        locked: false,
        frozen: true,
        linetype: 'CONTINUOUS',
        lineweight: 0.25,
        printable: true,
      },
    );

    const extCut = makeRectDoc('ext_cut.dxf', 90, 50, 'mm', 'ext-1', 0, 0, 'CUT');
    const built = buildCompositeNestDocument(
      base,
      base.entities.map((e) => e.id),
      true,
      [{ sourceId: 'f1', fileName: 'ext_cut.dxf', kind: 'file', doc: extCut, originalUnits: 'mm' }],
      { groupHoles: true, autoChainOpenContours: true, resolveBlocks: true, excludeNonCuttingLayers: true },
    );

    // 1. Nest WITHOUT dedicated NESTED layer -> ext_cut sits on isolated internal __nfl:f1:CUT
    const resNoDed = nestParts2D(built.compositeDoc, built.sourceEntityIds, {
      sheetWidth: 600,
      sheetHeight: 400,
      spacing: 5,
    });
    expect(resNoDed.placedCount).toBe(2);

    // Export Sheet DXF / G-Code must sanitize __nfl: prefix AND emit BOTH paths to G-Code!
    const sheetExport = buildSheetLocalExportDocument(built.compositeDoc, resNoDed, 0, {
      includeFrames: false,
      includeLabels: false,
    });
    expect(sheetExport).not.toBeNull();
    expect(sheetExport!.exportDoc.layers.some((l) => l.name.includes('__nfl:') || l.name.includes(':'))).toBe(false);
    expect(sheetExport!.exportDoc.entities.some((e) => e.layer.includes('__nfl:') || e.layer.includes(':'))).toBe(false);
    const gcode = exportDocumentToGcode(sheetExport!.exportDoc, sheetExport!.partEntityIds, {
      cutDepth: 2,
      stepDown: 2,
      feedRate: 600,
      units: 'mm',
    });
    expect(gcode.pathCount).toBe(2);

    // Apply to baseDoc must NOT leak __nfl:, must NOT mutate baseDoc's non-printable CUT flag, and must route to a visible printable layer!
    const appliedNoDed = prepareAppliedNestEntitiesAndLayers(
      resNoDed.addedEntities,
      new Set([...resNoDed.frameEntityIds, ...resNoDed.labelEntityIds]),
      base.layers,
      built.compositeDoc.layers,
    );
    expect(appliedNoDed.layers.some((l) => l.name.includes('__nfl:') || l.name.includes(':'))).toBe(false);
    expect(appliedNoDed.layers.find((l) => l.name === 'CUT')?.printable).toBe(false); // untouched!
    expect(appliedNoDed.layers.find((l) => l.name === 'CUT_NESTED')?.printable).toBe(true);
    expect(appliedNoDed.entities.some((e) => e.layer === 'CUT_NESTED')).toBe(true);

    // 2. Nest WITH dedicated NESTED layer when baseDoc's NESTED layer is hidden/frozen ->
    //    must route applied parts to NESTED_OUTPUT without un-hiding user's NESTED layer, AND G-Code still exports 2 paths!
    const resDed = nestParts2D(built.compositeDoc, built.sourceEntityIds, {
      sheetWidth: 600,
      sheetHeight: 400,
      spacing: 5,
      outputLayer: 'NESTED',
    });
    const sheetExportDed = buildSheetLocalExportDocument(built.compositeDoc, resDed, 0, {
      includeFrames: false,
      includeLabels: false,
    });
    const gcodeDed = exportDocumentToGcode(sheetExportDed!.exportDoc, sheetExportDed!.partEntityIds, {
      cutDepth: 2,
      stepDown: 2,
      feedRate: 600,
      units: 'mm',
    });
    expect(gcodeDed.pathCount).toBe(2);

    const appliedDed = prepareAppliedNestEntitiesAndLayers(
      resDed.addedEntities,
      new Set([...resDed.frameEntityIds, ...resDed.labelEntityIds]),
      base.layers,
      built.compositeDoc.layers,
    );
    expect(appliedDed.layers.find((l) => l.name === 'NESTED')?.visible).toBe(false); // untouched!
    expect(appliedDed.layers.find((l) => l.name === 'NESTED_OUTPUT')?.visible).toBe(true);
    expect(appliedDed.entities.filter((e) => e.layer === 'NESTED_OUTPUT')).toHaveLength(2);
    expect(sanitizeNestedLayerName('__nfl:hid:f2:BAD:NAME')).toBe('BAD_NAME');
  });

  it('nests a 10-file batch preserving source order with per-file quantities and per-file rotation overrides', () => {
    const base = createBlankDocument('BatchNest');
    const sources: NestExternalSource[] = Array.from({ length: 10 }, (_, i) => ({
      sourceId: `f-${i + 1}`,
      fileName: `part_${String(i + 1).padStart(2, '0')}.dxf`,
      kind: 'file',
      doc: makeRectDoc(`part_${i + 1}`, 120 + i * 10, 60 + (i % 3) * 15, 'mm', 'p'),
      originalUnits: 'mm',
    }));

    const built = buildCompositeNestDocument(base, [], false, sources, {
      groupHoles: true,
      autoChainOpenContours: true,
      resolveBlocks: true,
      excludeNonCuttingLayers: true,
    });
    expect(built.parts).toHaveLength(10);
    expect(built.parts.map((p) => p.label)).toEqual(sources.map((s) => s.fileName));

    const quantities: Record<string, number> = {};
    const partRotationsDeg: Record<string, number[]> = {};
    built.parts.forEach((p, idx) => {
      quantities[p.id] = idx % 2 === 0 ? 3 : 2;
      if (idx === 0) partRotationsDeg[p.id] = resolvePartRotationOverrideAngles('0')!;
      if (idx === 1) partRotationsDeg[p.id] = resolvePartRotationOverrideAngles('45')!;
    });

    const res = nestParts2D(built.compositeDoc, built.sourceEntityIds, {
      sheetWidth: 2500,
      sheetHeight: 1250,
      spacing: 5,
      quantities,
      partRotationsDeg,
      allowedRotationsDeg: [0, 90, 180, 270],
    });

    expect(res.placedCount).toBe(25);
    expect(res.unplacedIds).toHaveLength(0);
    const part0Placements = res.placements.filter((pl) => pl.partId === built.parts[0].id);
    expect(part0Placements).toHaveLength(3);
    expect(part0Placements.every((pl) => pl.rotationDeg === 0)).toBe(true);
  });

  it('disambiguates duplicate filenames and detects explicit vs unitless DXF headers', () => {
    const existing = new Set(['bracket.dxf', 'bracket (2).dxf']);
    expect(disambiguateSourceFileName('plate.dxf', existing)).toBe('plate.dxf');
    expect(disambiguateSourceFileName('bracket.dxf', existing)).toBe('bracket (3).dxf');

    expect(dxfDeclaresExplicitUnits('0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n1\n0\nENDSEC\n0\nEOF\n')).toBe(true);
    expect(dxfDeclaresExplicitUnits('0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n0\n0\nENDSEC\n0\nEOF\n')).toBe(false);
    expect(dxfDeclaresExplicitUnits('0\nSECTION\n2\nENTITIES\n0\nENDSEC\n0\nEOF\n')).toBe(false);
    // Regression: 999 comment containing "ENDSEC" BETWEEN `9 / $INSUNITS` and `70 / 1` must still parse units='in' & hasExplicitUnits=true!
    const dxfCommentBetween =
      '0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n999\nComment with ENDSEC inside header\n70\n1\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nCIRCLE\n8\n0\n10\n1\n20\n1\n40\n1\n0\nENDSEC\n0\nEOF\n';
    const parsedCommentDxf = parseDxfWithStats(dxfCommentBetween, 'inch_comment.dxf');
    expect(parsedCommentDxf.hasExplicitUnits).toBe(true);
    expect(parsedCommentDxf.doc.settings.units).toBe('in');
    expect(dxfDeclaresExplicitUnits(dxfCommentBetween)).toBe(true);
  });

  it('resolves 3-column BOM filenames strictly across all parts (never matching .dwg to .dxf, blank names, or ambiguous multi-contour files)', () => {
    const base = createBlankDocument('Blank');
    const coverDoc = makeRectDoc('cover.dxf', 100, 60, 'mm', 'c1');
    const plateDoc = makeRectDoc('plate.dxf', 120, 80, 'mm', 'p1', 0, 0);
    plateDoc.entities.push({
      ...makeBaseProps(plateDoc),
      id: 'p2',
      type: 'polyline',
      closed: true,
      vertices: [
        { x: 200, y: 0 },
        { x: 280, y: 0 },
        { x: 280, y: 60 },
        { x: 200, y: 60 },
      ],
    });

    const built = buildCompositeNestDocument(
      base,
      [],
      false,
      [
        { sourceId: 'f1', fileName: 'cover.dxf', kind: 'file', doc: coverDoc, originalUnits: 'mm' },
        { sourceId: 'f2', fileName: 'plate.dxf', kind: 'file', doc: plateDoc, originalUnits: 'mm' },
      ],
      { groupHoles: true, autoChainOpenContours: true, resolveBlocks: true, excludeNonCuttingLayers: true },
    );
    expect(built.parts.map((p) => p.label)).toEqual(['cover.dxf', 'plate.dxf #1', 'plate.dxf #2']);

    // 1. Explicit `.dwg` MUST NOT match `.dxf`!
    // 2. Stem-only `cover` (no extension) uniquely matches `cover.dxf`.
    // 3. Ambiguous `plate.dxf` (2 contours) returns ambiguous, NEVER mutates #1!
    // 4. Explicit `plate.dxf #2` uniquely matches #2.
    // 5. Explicit 3-col BOM with blank filename (`\t5\t90`) detects hasNameColumn=true and marks unmatched (NEVER mutates focused row!).
    const paste = parseSpreadsheetPaste(
      'Part\tQty\tRotation\ncover.dwg\t7\t90\ncover\t4\t0°\nplate.dxf\t6\t90\nplate.dxf #2\t3\t45\n\t5\t90',
      'qty',
    );
    expect(paste.hasNameColumn).toBe(true);
    const resolved = resolveBomPasteRowTargets(paste.rows, built.parts, built.partMetaById);
    expect(resolved).toEqual([
      { kind: 'unmatched', label: 'cover.dwg' },
      { kind: 'matched', partId: built.parts[0].id },
      { kind: 'ambiguous', label: 'plate.dxf', count: 2 },
      { kind: 'matched', partId: built.parts[2].id },
      { kind: 'unmatched', label: '(blank filename)' },
    ]);

    // Blank-only 3-col BOM (`\t5\t90` with no header) ALSO detects hasNameColumn=true and refuses to touch focused row!
    const blankOnly3Col = parseSpreadsheetPaste('\t5\t90', 'qty');
    expect(blankOnly3Col.hasNameColumn).toBe(true);
    expect(resolveBomPasteRowTargets(blankOnly3Col.rows, built.parts, built.partMetaById)).toEqual([
      { kind: 'unmatched', label: '(blank filename)' },
    ]);

    // Headerless numeric part-number BOM (`123\t5\t90`) MUST detect hasNameColumn=true and match `123.dxf` by stem (NOT set Qty=123, Rot=5° on focused row!)
    const numPartDoc = makeRectDoc('123.dxf', 90, 50, 'mm', 'n1');
    const bracketDoc = makeRectDoc('bracket.dxf', 110, 65, 'mm', 'b1');
    const builtWithNum = buildCompositeNestDocument(
      base,
      [],
      false,
      [
        { sourceId: 'f1', fileName: 'cover.dxf', kind: 'file', doc: coverDoc, originalUnits: 'mm' },
        { sourceId: 'f2', fileName: '123.dxf', kind: 'file', doc: numPartDoc, originalUnits: 'mm' },
        { sourceId: 'f3', fileName: 'bracket.dxf', kind: 'file', doc: bracketDoc, originalUnits: 'mm' },
      ],
      { groupHoles: true, autoChainOpenContours: true, resolveBlocks: true, excludeNonCuttingLayers: true },
    );
    const bomCtx = { parts: builtWithNum.parts, partMetaById: builtWithNum.partMetaById };
    const numBom = parseSpreadsheetPaste('123\t5\t90', 'qty', bomCtx);
    expect(numBom.hasNameColumn).toBe(true);
    expect(numBom.ambiguousNumericLabels).toEqual([]);
    expect(numBom.rows).toEqual([{ rowLabel: '123', enabled: true, qty: 5, rotation: '90' }]);
    expect(resolveBomPasteRowTargets(numBom.rows, builtWithNum.parts, builtWithNum.partMetaById)).toEqual([
      { kind: 'matched', partId: builtWithNum.parts[1].id },
    ]);

    // Headerless filename-led BOM with empty or omitted Rotation (`bracket.dxf\t5\t` & `bracket.dxf\t90`)
    // MUST resolve by filename to `bracket.dxf` and NEVER apply Rotation 5°/90° to the focused row (`cover.dxf`)!
    const fileEmptyRot = parseSpreadsheetPaste('bracket.dxf\t5\t', 'qty', bomCtx);
    expect(fileEmptyRot.hasNameColumn).toBe(true);
    expect(fileEmptyRot.invalidLines).toEqual([]);
    expect(fileEmptyRot.rows).toEqual([{ rowLabel: 'bracket.dxf', enabled: true, qty: 5 }]);
    expect(resolveBomPasteRowTargets(fileEmptyRot.rows, builtWithNum.parts, builtWithNum.partMetaById)).toEqual([
      { kind: 'matched', partId: builtWithNum.parts[2].id },
    ]);

    const fileTwoCol = parseSpreadsheetPaste('bracket.dxf\t90', 'qty', bomCtx);
    expect(fileTwoCol.hasNameColumn).toBe(true);
    expect(fileTwoCol.invalidLines).toEqual([]);
    expect(fileTwoCol.rows).toEqual([{ rowLabel: 'bracket.dxf', enabled: true, qty: 90 }]);
    expect(resolveBomPasteRowTargets(fileTwoCol.rows, builtWithNum.parts, builtWithNum.partMetaById)).toEqual([
      { kind: 'matched', partId: builtWithNum.parts[2].id },
    ]);

    // Headerless 3-col numeric BOM with blank Rotation and non-rotation Qty (`123\t7\t`) resolves unambiguously to `123.dxf`!
    const numQtyOnly = parseSpreadsheetPaste('123\t7\t', 'qty', bomCtx);
    expect(numQtyOnly.hasNameColumn).toBe(true);
    expect(numQtyOnly.ambiguousNumericLabels).toEqual([]);
    expect(numQtyOnly.rows).toEqual([{ rowLabel: '123', enabled: true, qty: 7 }]);
    expect(resolveBomPasteRowTargets(numQtyOnly.rows, builtWithNum.parts, builtWithNum.partMetaById)).toEqual([
      { kind: 'matched', partId: builtWithNum.parts[1].id },
    ]);

    // Genuinely ambiguous headerless numeric paste (`123\t5\t`, `123\t5`, `123\t\t`, `123\t` when `123.dxf` is loaded):
    // MUST refuse to apply (rows=[]) and report ambiguousNumericLabels=['123'] — NEVER mutate focused `cover.dxf`!
    const ambiguousTrailing = parseSpreadsheetPaste('123\t5\t', 'qty', bomCtx);
    expect(ambiguousTrailing.rows).toEqual([]);
    expect(ambiguousTrailing.ambiguousNumericLabels).toEqual(['123']);

    const ambiguousTwoCol = parseSpreadsheetPaste('123\t5', 'qty', bomCtx);
    expect(ambiguousTwoCol.rows).toEqual([]);
    expect(ambiguousTwoCol.ambiguousNumericLabels).toEqual(['123']);

    const ambiguousBlankVals3 = parseSpreadsheetPaste('123\t\t', 'qty', bomCtx);
    expect(ambiguousBlankVals3.rows).toEqual([]);
    expect(ambiguousBlankVals3.ambiguousNumericLabels).toEqual(['123']);

    const ambiguousBlankVals2 = parseSpreadsheetPaste('123\t', 'qty', bomCtx);
    expect(ambiguousBlankVals2.rows).toEqual([]);
    expect(ambiguousBlankVals2.ambiguousNumericLabels).toEqual(['123']);

    // Adding an explicit header resolves the exact same numeric paste cleanly in EITHER direction (and honors column order)!
    const explicitQtyHeader = parseSpreadsheetPaste('Qty\tRotation\n123\t5\t', 'qty', bomCtx);
    expect(explicitQtyHeader.hasNameColumn).toBe(false);
    expect(explicitQtyHeader.ambiguousNumericLabels).toEqual([]);
    expect(explicitQtyHeader.rows).toEqual([{ enabled: true, qty: 123, rotation: '5' }]);

    const explicitPartHeader = parseSpreadsheetPaste('Part\tQty\tRotation\n123\t5\t', 'qty', bomCtx);
    expect(explicitPartHeader.hasNameColumn).toBe(true);
    expect(explicitPartHeader.ambiguousNumericLabels).toEqual([]);
    expect(explicitPartHeader.rows).toEqual([{ rowLabel: '123', enabled: true, qty: 5 }]);

    const reversedHeader = parseSpreadsheetPaste('Rotation\tQty\n90\t5', 'qty', bomCtx);
    expect(reversedHeader.headerSkipped).toBe(true);
    expect(reversedHeader.hasNameColumn).toBe(false);
    expect(reversedHeader.rows).toEqual([{ enabled: true, qty: 5, rotation: '90' }]);

    // Trailing empty tab on a 2-column Qty+Rotation paste (`4\t90\t`) where `'4'` is NOT a loaded part
    // MUST remain a clean sequential 2-col paste!
    const trailingTab2Col = parseSpreadsheetPaste('4\t90\t', 'qty', bomCtx);
    expect(trailingTab2Col.hasNameColumn).toBe(false);
    expect(trailingTab2Col.ambiguousNumericLabels).toEqual([]);
    expect(trailingTab2Col.rows).toEqual([{ enabled: true, qty: 4, rotation: '90' }]);

    // Invalid numeric Qty with valid Rotation (`2,5\t90`) and stray note columns (`4\t90\n2\t0\tnote`, `4\t90\n2\t7\tnote`, `4\t90\n2,5\t90\tnote`)
    // MUST reject the bad line atomically as `{}` and NEVER flip sibling lines to BOM mode!
    const badDecimalRow = parseSpreadsheetPaste('2,5\t90', 'qty', bomCtx);
    expect(badDecimalRow.hasNameColumn).toBe(false);
    expect(badDecimalRow.rows).toEqual([{}]);
    expect(badDecimalRow.invalidLines).toEqual([1]);

    for (const stray of ['4\t90\n2\t0\tnote', '4\t90\n2\t7\tnote', '4\t90\n2,5\t90\tnote', '4\t90\n123\t7\tnote']) {
      const res = parseSpreadsheetPaste(stray, 'qty', bomCtx);
      expect(res.hasNameColumn).toBe(false);
      expect(res.ambiguousNumericLabels).toEqual([]);
      expect(res.rows).toEqual([{ enabled: true, qty: 4, rotation: '90' }, {}]);
      expect(res.invalidLines).toEqual([2]);
    }

    // Duplicate-role, extra-column, or misplaced header rows MUST be rejected cleanly with zero mutations!
    const dupHeader = parseSpreadsheetPaste('Qty\tRotation\tQty\n4\t90\t5', 'qty', bomCtx);
    expect(dupHeader.rows).toEqual([]);
    expect(dupHeader.invalidLines).toEqual([1]);

    const extraColDupHeader = parseSpreadsheetPaste('Qty\tRotation\tQty\tNotes\n4\t90\t5\t', 'qty', bomCtx);
    expect(extraColDupHeader.rows).toEqual([]);
    expect(extraColDupHeader.invalidLines).toEqual([1]);

    const unknownColHeader = parseSpreadsheetPaste('Qty\tNotes\n4\t90\t5', 'qty', bomCtx);
    expect(unknownColHeader.rows).toEqual([]);
    expect(unknownColHeader.invalidLines).toEqual([1]);

    const leadingBlankDupHeader = parseSpreadsheetPaste('\nQty\tRotation\tQty\n4\t90\t5', 'qty', bomCtx);
    expect(leadingBlankDupHeader.rows).toEqual([]);
    expect(leadingBlankDupHeader.invalidLines).toEqual([2]);

    // Value-less named row (`4\t90\nplate.dxf\t\t`), unmatched filename (`4\t90\nmissing.dxf\t7\t`),
    // and unmatched 3-col numeric row (`4\t90\n2\t5\t0` / `4\t90\t\n2\t7\t`) MUST NOT mutate `4.dxf`!
    const part4Doc = makeRectDoc('4.dxf', 80, 40, 'mm', 'p4');
    const builtWith4 = buildCompositeNestDocument(
      base,
      [],
      false,
      [
        { sourceId: 'f1', fileName: 'cover.dxf', kind: 'file', doc: coverDoc, originalUnits: 'mm' },
        { sourceId: 'f2', fileName: '4.dxf', kind: 'file', doc: part4Doc, originalUnits: 'mm' },
        { sourceId: 'f3', fileName: 'plate.dxf', kind: 'file', doc: bracketDoc, originalUnits: 'mm' },
      ],
      { groupHoles: true, autoChainOpenContours: true, resolveBlocks: true, excludeNonCuttingLayers: true },
    );
    const bomCtx4 = { parts: builtWith4.parts, partMetaById: builtWith4.partMetaById };
    for (const guarded of [
      '4\t90\nplate.dxf\t\t',
      '4\t90\nmissing.dxf\t7\t',
      '4\t90\n2\t5\t0',
      '4\t90\t\n2\t7\t',
    ]) {
      const res = parseSpreadsheetPaste(guarded, 'qty', bomCtx4);
      expect(res.hasNameColumn).toBe(false);
      expect(res.rows).toEqual([]);
      expect(res.ambiguousNumericLabels).toEqual(['4']);
    }

    // Without `4.dxf` loaded, `4\t90\n2\t5\t0` and `4\t90\t\n2\t7\t` stay sequential: row 1 applies and row 2 fails atomically!
    for (const seqWithBadRow of ['4\t90\n2\t5\t0', '4\t90\t\n2\t7\t']) {
      const res = parseSpreadsheetPaste(seqWithBadRow, 'qty', bomCtx);
      expect(res.hasNameColumn).toBe(false);
      expect(res.ambiguousNumericLabels).toEqual([]);
      expect(res.rows).toEqual([{ enabled: true, qty: 4, rotation: '90' }, {}]);
      expect(res.invalidLines).toEqual([2]);
    }

    // With BOTH `4.dxf` and single-contour `plate.dxf` loaded, a uniquely matched named BOM sibling (`4\t90\nplate.dxf\t5`) disambiguates cleanly!
    const matchedBomSibling = parseSpreadsheetPaste('4\t90\nplate.dxf\t5', 'qty', bomCtx4);
    expect(matchedBomSibling.hasNameColumn).toBe(true);
    expect(matchedBomSibling.ambiguousNumericLabels).toEqual([]);
    expect(matchedBomSibling.rows).toEqual([
      { rowLabel: '4', enabled: true, qty: 90 },
      { rowLabel: 'plate.dxf', enabled: true, qty: 5 },
    ]);

    // Regression: malformed header (`Qty\tNotes\n4\t90\t5`) MUST still be refused even when `Qty.dxf` is loaded,
    // AND misplaced single-column headers (`\nQty\n4`, `\nRotation\n90`) MUST be refused cleanly!
    const qtyNamedDoc = makeRectDoc('Qty.dxf', 70, 40, 'mm', 'q1');
    const builtWithQtyAndMultiPlate = buildCompositeNestDocument(
      base,
      [],
      false,
      [
        { sourceId: 'f1', fileName: 'Qty.dxf', kind: 'file', doc: qtyNamedDoc, originalUnits: 'mm' },
        { sourceId: 'f2', fileName: '4.dxf', kind: 'file', doc: part4Doc, originalUnits: 'mm' },
        { sourceId: 'f3', fileName: 'plate.dxf', kind: 'file', doc: plateDoc, originalUnits: 'mm' }, // 2 contours!
      ],
      { groupHoles: true, autoChainOpenContours: true, resolveBlocks: true, excludeNonCuttingLayers: true },
    );
    const bomCtxMulti = {
      parts: builtWithQtyAndMultiPlate.parts,
      partMetaById: builtWithQtyAndMultiPlate.partMetaById,
    };

    const qtyNotesWithQtyFile = parseSpreadsheetPaste('Qty\tNotes\n4\t90\t5', 'qty', bomCtxMulti);
    expect(qtyNotesWithQtyFile.rows).toEqual([]);
    expect(qtyNotesWithQtyFile.invalidLines).toEqual([1]);

    const misplacedSingleHeader = parseSpreadsheetPaste('\nQty\n4', 'qty', bomCtxMulti);
    expect(misplacedSingleHeader.rows).toEqual([]);
    expect(misplacedSingleHeader.invalidLines).toEqual([2]);

    const misplacedRotHeader = parseSpreadsheetPaste('\nRotation\n90', 'rotation', bomCtxMulti);
    expect(misplacedRotHeader.rows).toEqual([]);
    expect(misplacedRotHeader.invalidLines).toEqual([2]);

    // Mid-paste single-token header under a sequential Qty+Rotation header MUST refuse the paste cleanly!
    const midPasteHeader = parseSpreadsheetPaste('Qty\tRotation\n4\t90\nQty\t\n2\t45', 'qty', bomCtxMulti);
    expect(midPasteHeader.rows).toEqual([]);
    expect(midPasteHeader.invalidLines).toEqual([3]);

    // Headerless BOM with a value-less row for a loaded part literally named `Qty.dxf` (`cover\t4\nQty\t`)
    // MUST still apply `cover` Qty=4 and leave `Qty.dxf` untouched!
    const builtWithCoverAndQty = buildCompositeNestDocument(
      base,
      [],
      false,
      [
        { sourceId: 'f1', fileName: 'cover.dxf', kind: 'file', doc: coverDoc, originalUnits: 'mm' },
        { sourceId: 'f2', fileName: 'Qty.dxf', kind: 'file', doc: qtyNamedDoc, originalUnits: 'mm' },
      ],
      { groupHoles: true, autoChainOpenContours: true, resolveBlocks: true, excludeNonCuttingLayers: true },
    );
    const bomCtxCoverQty = { parts: builtWithCoverAndQty.parts, partMetaById: builtWithCoverAndQty.partMetaById };
    const headerlessQtyPart = parseSpreadsheetPaste('cover\t4\nQty\t', 'qty', bomCtxCoverQty);
    expect(headerlessQtyPart.hasNameColumn).toBe(true);
    expect(headerlessQtyPart.invalidLines).toEqual([]);
    expect(headerlessQtyPart.rows).toEqual([
      { rowLabel: 'cover', enabled: true, qty: 4 },
      { rowLabel: 'Qty' },
    ]);

    // Ambiguous multi-contour `plate.dxf` (2 contours) MUST NOT override the numeric ambiguity guard on `4\t90\nplate.dxf\t5`!
    const ambiguousSiblingOverride = parseSpreadsheetPaste('4\t90\nplate.dxf\t5', 'qty', bomCtxMulti);
    expect(ambiguousSiblingOverride.hasNameColumn).toBe(false);
    expect(ambiguousSiblingOverride.rows).toEqual([]);
    expect(ambiguousSiblingOverride.ambiguousNumericLabels).toEqual(['4']);

    // Explicitly naming one contour (`plate.dxf #1`) IS a unique match and disambiguates cleanly!
    const uniqueContourSibling = parseSpreadsheetPaste('4\t90\nplate.dxf #1\t5', 'qty', bomCtxMulti);
    expect(uniqueContourSibling.hasNameColumn).toBe(true);
    expect(uniqueContourSibling.ambiguousNumericLabels).toEqual([]);
    expect(uniqueContourSibling.rows).toEqual([
      { rowLabel: '4', enabled: true, qty: 90 },
      { rowLabel: 'plate.dxf #1', enabled: true, qty: 5 },
    ]);
  });

  it('exports 100% of previewed contours to G-code even when user parts live on DEFPOINTS (excludeNonCutting=false & no NESTED layer)', () => {
    const base = makeRectDoc('DefpBase', 100, 60, 'mm', 'defp-1', 0, 0, 'DEFPOINTS');
    const ext = makeRectDoc('cut.dxf', 80, 50, 'mm', 'cut-1', 0, 0, 'CUT');
    const built = buildCompositeNestDocument(
      base,
      base.entities.map((e) => e.id),
      true,
      [{ sourceId: 'f1', fileName: 'cut.dxf', kind: 'file', doc: ext, originalUnits: 'mm' }],
      { groupHoles: true, autoChainOpenContours: true, resolveBlocks: true, excludeNonCuttingLayers: false },
    );
    const res = nestParts2D(built.compositeDoc, built.sourceEntityIds, {
      sheetWidth: 600,
      sheetHeight: 400,
      spacing: 5,
      excludeNonCuttingLayers: false,
    });
    expect(res.placedCount).toBe(2);
    const sheetExport = buildSheetLocalExportDocument(built.compositeDoc, res, 0, {
      includeFrames: false,
      includeLabels: false,
    });
    expect(sheetExport).not.toBeNull();
    const gc = exportDocumentToGcode(sheetExport!.exportDoc, sheetExport!.partEntityIds, {
      cutDepth: 2,
      stepDown: 2,
      feedRate: 600,
      units: 'mm',
      includeNonPrintableLayers: true,
    });
    expect(gc.pathCount).toBe(2);
    expect(gc.skippedCount).toBe(0);
  });

  it('preserves strict 1:1 row alignment on Excel paste (blank lines, leading tabs, invalid rows, Danish decimals, 3-column BOM)', () => {
    expect(parseRotationToken('0°')).toBe('0');
    expect(parseRotationToken('låst')).toBe('0');
    expect(parseRotationToken('0/180')).toBe('0-180');
    expect(parseRotationToken('90°')).toBe('90');
    expect(parseRotationToken('45')).toBe('45');
    expect(parseRotationToken('15')).toBe('15');
    expect(parseRotationToken('fri')).toBe('5');
    expect(parseRotationToken('auto')).toBe('auto');

    expect(parseStrictQtyToken('3.00')).toEqual({ ok: true, value: 3, capped: false });
    expect(parseStrictQtyToken('999')).toEqual({ ok: true, value: 999, capped: false });
    expect(parseStrictQtyToken('1500')).toEqual({ ok: true, value: 1500, capped: false });
    expect(parseStrictQtyToken('12000')).toEqual({ ok: true, value: NEST_MAX_PART_QTY, capped: true });
    expect(parseStrictQtyToken('1.5')).toEqual({ ok: false });
    expect(parseStrictQtyToken('2,5')).toEqual({ ok: false });

    // Regression: leading blank line (`\n4\n2`) MUST preserve row 0 as {} and NEVER shift rows up!
    const leadingBlank = parseSpreadsheetPaste('\n4\n2\n', 'qty');
    expect(leadingBlank.rows).toEqual([{}, { enabled: true, qty: 4 }, { enabled: true, qty: 2 }]);

    // Critical alignment regressions:
    // Line 1: header -> skipped
    // Line 2 (row 0): 4 \t 90°
    // Line 3 (row 1): empty Qty + 90° (`\t90`) -> MUST NOT become Qty 90!
    // Line 4 (row 2): completely blank line -> MUST remain {} (no row shift!)
    // Line 5 (row 3): invalid rotation `30°` with Qty 2 -> whole line rejected atomically as {}, flagged invalid, no shift!
    // Line 6 (row 4): Danish decimal `2,5` -> MUST NOT split into Qty=2 & Rot=5°!
    // Line 7 (row 5): `0\t0` -> disabled + rot=0
    const aligned = parseSpreadsheetPaste(
      'Antal\tRotation\n4\t90°\n\t90\n\n2\t30°\n2,5\n0\t0',
      'qty',
    );
    expect(aligned.headerSkipped).toBe(true);
    expect(aligned.rows).toEqual([
      { enabled: true, qty: 4, rotation: '90' },
      { rotation: '90' }, // Qty untouched!
      {}, // Blank row preserved!
      {}, // Invalid 30° -> whole line rejected atomically (no half-applied Qty=2), zero row shift!
      {}, // 2,5 flagged invalid, NOT split into Qty=2, Rot=5!
      { enabled: false, rotation: '0' },
    ]);
    expect(aligned.invalidLines).toEqual([5, 6]);

    // 3-column BOM paste (`Part\tQty\tRotation`)
    const bom = parseSpreadsheetPaste('Part\tQty\tRotation\nbracket-a.dxf\t5\t0°\nplate.dxf\t3.00\t45°', 'qty');
    expect(bom.hasNameColumn).toBe(true);
    expect(bom.invalidLines).toEqual([]);
    expect(bom.rows).toEqual([
      { rowLabel: 'bracket-a.dxf', enabled: true, qty: 5, rotation: '0' },
      { rowLabel: 'plate.dxf', enabled: true, qty: 3, rotation: '45' },
    ]);

    // Rotation-only column paste preserving blank lines
    const rotOnly = parseSpreadsheetPaste('0\n\n45\nauto', 'rotation');
    expect(rotOnly.rows).toEqual([{ rotation: '0' }, {}, { rotation: '45' }, { rotation: 'auto' }]);
  });
});
