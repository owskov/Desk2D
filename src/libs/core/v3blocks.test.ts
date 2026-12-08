import { describe, expect, it } from 'vitest';
import { writeDxf } from '@dxf/index';
import {
  BlockDefinition,
  createBlankDocument,
  ImageEntity,
  InsertEntity,
  LineEntity,
  PolylineEntity,
  TextEntity,
} from './types';
import { entityBBox, makeBaseProps, resolveInsertEntities } from './entityOps';
import {
  addAttributeDefToBlock,
  applyDynamicGripAction,
  bindXrefIntoDocument,
  clipImageEntity,
  clipXrefEntity,
  createWBlockDocument,
  createXrefFromDocument,
  enterBlockEditorSession,
  getDynamicBlockGrips,
  reloadXrefEntity,
  removeAttributeDefFromBlock,
  resolveBlockAttributeTexts,
  resolveDynamicInsertEntities,
  saveBlockEditorSession,
  syncBlockAttributes,
  updateInsertAttributes,
} from './blockOps';
import { insertLibrarySymbol, STANDARD_SYMBOL_LIBRARY } from './symbolLibrary';
import {
  computeBlockLocalBounds,
  getAllBuiltInSymbols,
  insertExpandedSymbolsBatch,
  searchSymbolLibrary,
} from './v4SymbolLibrary';

describe('Free2dCad v3.0 — Blocks, Attributes, Dynamic Blocks, XREFs & Symbol Library', () => {
  it('supports ATTDEF, ATTSYNC, ATTEDIT, BATTMAN removal, and resolveBlockAttributeTexts', () => {
    let doc = createBlankDocument('AttributesTest', 'mm');

    const tagBlock: BlockDefinition = {
      name: 'EQUIP-TAG',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...makeBaseProps(doc),
          type: 'circle',
          center: { x: 0, y: 0 },
          radius: 15,
        },
      ],
      attDefs: [
        {
          tag: 'ID',
          prompt: 'Equipment ID',
          defaultValue: 'EQ-01',
          position: { x: 10, y: 5 },
          height: 4,
          rotation: 0,
        },
      ],
    };
    doc.blocks['EQUIP-TAG'] = tagBlock;

    const ins1: InsertEntity = {
      ...makeBaseProps(doc),
      id: 'ins_1',
      type: 'insert',
      blockName: 'EQUIP-TAG',
      position: { x: 100, y: 200 },
      scaleX: 2,
      scaleY: 2,
      rotation: Math.PI * 0.5,
      attributes: { ID: 'PUMP-101' },
    };
    const ins2: InsertEntity = {
      ...makeBaseProps(doc),
      id: 'ins_2',
      type: 'insert',
      blockName: 'EQUIP-TAG',
      position: { x: 50, y: 50 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    };
    doc.entities.push(ins1, ins2);

    // ATTDEF: Add a second attribute definition (RATING)
    doc = addAttributeDefToBlock(doc, 'EQUIP-TAG', {
      tag: 'RATING',
      prompt: 'Power Rating',
      defaultValue: '15kW',
      position: { x: 10, y: -5 },
      height: 3,
    });
    expect(doc.blocks['EQUIP-TAG'].attDefs).toHaveLength(2);

    // ATTSYNC: Populates new tag defaults WITHOUT overwriting customized ID='PUMP-101'
    doc = syncBlockAttributes(doc, 'EQUIP-TAG');
    const synced1 = doc.entities.find((e) => e.id === 'ins_1') as InsertEntity;
    const synced2 = doc.entities.find((e) => e.id === 'ins_2') as InsertEntity;
    expect(synced1.attributes).toEqual({ ID: 'PUMP-101', RATING: '15kW' });
    expect(synced2.attributes).toEqual({ ID: 'EQ-01', RATING: '15kW' });

    // ATTEDIT: Update RATING on ins_1 while preserving ID
    doc = updateInsertAttributes(doc, 'ins_1', { RATING: '22kW' });
    const edited1 = doc.entities.find((e) => e.id === 'ins_1') as InsertEntity;
    expect(edited1.attributes).toEqual({ ID: 'PUMP-101', RATING: '22kW' });

    // resolveBlockAttributeTexts: Positioned, scaled (2x), and rotated (90 deg CCW)
    const texts = resolveBlockAttributeTexts(edited1, doc.blocks['EQUIP-TAG']);
    expect(texts).toHaveLength(2);
    // Offset (10, 5) * 2 = (20, 10), rotated +90 deg -> (-10, 20) + (100, 200) = (90, 220)
    expect(texts[0].text).toBe('PUMP-101');
    expect(texts[0].position.x).toBeCloseTo(90, 5);
    expect(texts[0].position.y).toBeCloseTo(220, 5);
    expect(texts[0].height).toBeCloseTo(8, 5);
    expect(texts[0].rotation).toBeCloseTo(Math.PI * 0.5, 5);
    expect(texts[1].text).toBe('22kW');

    // BATTMAN removeAttributeDefFromBlock + ATTSYNC cleans up removed tag
    doc = removeAttributeDefFromBlock(doc, 'EQUIP-TAG', 'RATING');
    doc = syncBlockAttributes(doc, 'EQUIP-TAG');
    const afterRemove = doc.entities.find((e) => e.id === 'ins_1') as InsertEntity;
    expect(afterRemove.attributes).toEqual({ ID: 'PUMP-101' });
  });

  it('evaluates Dynamic Block flipX, stretchX, visibilityState, and interactive grips', () => {
    const doc = createBlankDocument('DynamicBlockTest', 'mm');

    const dynBlock: BlockDefinition = {
      name: 'DYN-PANEL',
      basePoint: { x: 0, y: 0 },
      entities: [
        // Entity 0: Frame rectangle (0,0) -> (100,40)
        {
          ...makeBaseProps(doc),
          id: 'frame',
          type: 'polyline',
          vertices: [
            { x: 0, y: 0 },
            { x: 100, y: 0 },
            { x: 100, y: 40 },
            { x: 0, y: 40 },
          ],
          closed: true,
        },
        // Entity 1: Single diagonal brace (for 'SingleBrace' visibility)
        {
          ...makeBaseProps(doc),
          id: 'brace1',
          type: 'line',
          p1: { x: 0, y: 0 },
          p2: { x: 100, y: 40 },
        },
        // Entity 2: Cross brace (for 'CrossBrace' visibility)
        {
          ...makeBaseProps(doc),
          id: 'brace2',
          type: 'line',
          p1: { x: 0, y: 40 },
          p2: { x: 100, y: 0 },
        },
      ],
      dynamicParams: [
        {
          id: 'stretch_w',
          kind: 'stretch',
          name: 'Panel Width',
          position: { x: 100, y: 0 },
          axis: 'x',
        },
        {
          id: 'flip_h',
          kind: 'flip',
          name: 'Flip Horizontal',
          position: { x: 50, y: 20 },
          axis: 'x',
        },
        {
          id: 'rot_p',
          kind: 'rotate',
          name: 'Angle',
          position: { x: 100, y: 20 },
        },
        {
          id: 'vis_mode',
          kind: 'visibility',
          name: 'Bracing',
          position: { x: 0, y: 50 },
          states: {
            Plain: [0],
            SingleBrace: [0, 1],
            CrossBrace: [0, 1, 2],
          },
        },
      ],
    };
    doc.blocks['DYN-PANEL'] = dynBlock;

    let ins: InsertEntity = {
      ...makeBaseProps(doc),
      id: 'dyn_ins',
      type: 'insert',
      blockName: 'DYN-PANEL',
      position: { x: 10, y: 20 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      dynamicValues: {
        visibilityState: 'Plain',
      },
    };

    // 1. Visibility filtering: 'Plain' keeps only entity index 0
    expect(resolveDynamicInsertEntities(ins, doc)).toHaveLength(1);
    ins = applyDynamicGripAction(ins, 'vis_mode', { x: 10, y: 70 }, doc);
    expect(ins.dynamicValues?.visibilityState).toBe('SingleBrace');
    expect(resolveDynamicInsertEntities(ins, doc)).toHaveLength(2);

    // 2. StretchX via interactive grip drag (+35 units -> width becomes 135, world maxX = 10 + 135 = 145)
    const gripsBefore = getDynamicBlockGrips(ins, doc);
    expect(gripsBefore).toHaveLength(4);
    const stretchGrip = gripsBefore.find((g) => g.gripId === 'stretch_w')!;
    expect(stretchGrip.point).toEqual({ x: 110, y: 20 });

    ins = applyDynamicGripAction(ins, 'stretch_w', { x: 145, y: 20 }, doc);
    expect(ins.dynamicValues?.stretchX).toBeCloseTo(35, 5);
    const stretchedEntities = resolveDynamicInsertEntities(ins, doc);
    const stretchedFrame = stretchedEntities[0] as PolylineEntity;
    expect(stretchedFrame.vertices[0].x).toBeCloseTo(10, 5); // base vertex stays fixed at x=10
    expect(stretchedFrame.vertices[1].x).toBeCloseTo(145, 5); // far vertex stretched to 10 + 135 = 145

    // 3. FlipX mirrors stretched geometry across basePoint X (world x: 10 .. 10 - 135 = -125)
    ins = applyDynamicGripAction(ins, 'flip_h', { x: 0, y: 0 }, doc);
    expect(ins.dynamicValues?.flipX).toBe(true);
    const flippedEntities = resolveDynamicInsertEntities(ins, doc);
    const flippedFrame = flippedEntities[0] as PolylineEntity;
    expect(flippedFrame.vertices[0].x).toBeCloseTo(10, 5);
    expect(flippedFrame.vertices[1].x).toBeCloseTo(-125, 5);
  });

  it('runs BEDIT enterBlockEditorSession & saveBlockEditorSession updating all inserts', () => {
    let doc = createBlankDocument('BeditTest', 'mm');
    doc.blocks['COLUMN'] = {
      name: 'COLUMN',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...makeBaseProps(doc),
          id: 'c1',
          type: 'circle',
          center: { x: 0, y: 0 },
          radius: 15,
        },
      ],
    };

    const insA: InsertEntity = {
      ...makeBaseProps(doc),
      id: 'col_a',
      type: 'insert',
      blockName: 'COLUMN',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    };
    const insB: InsertEntity = {
      ...makeBaseProps(doc),
      id: 'col_b',
      type: 'insert',
      blockName: 'COLUMN',
      position: { x: 300, y: 0 },
      scaleX: 2,
      scaleY: 2,
      rotation: 0,
    };
    doc.entities.push(insA, insB);

    expect(enterBlockEditorSession(doc, 'NON_EXISTENT')).toBeNull();
    const session = enterBlockEditorSession(doc, 'COLUMN');
    expect(session).not.toBeNull();
    expect(session!.editingEntities).toHaveLength(1);

    // Mutate editingEntities copy without mutating original doc prior to BSAVE
    const crossLine: LineEntity = {
      ...makeBaseProps(doc),
      id: 'c_cross',
      type: 'line',
      p1: { x: -20, y: 0 },
      p2: { x: 20, y: 0 },
    };
    session!.editingEntities.push(crossLine);
    expect(resolveInsertEntities(insA, doc)).toHaveLength(1);

    // Commit BSAVE -> both insA and insB now resolve 2 child entities!
    doc = saveBlockEditorSession(doc, 'COLUMN', session!.editingEntities, session!.basePoint);
    const resolvedA = resolveInsertEntities(insA, doc);
    const resolvedB = resolveInsertEntities(insB, doc);
    expect(resolvedA).toHaveLength(2);
    expect(resolvedB).toHaveLength(2);
    const bbB = entityBBox(insB, doc);
    expect(bbB.minX).toBeCloseTo(260, 5); // 300 - 20 * 2
    expect(bbB.maxX).toBeCloseTo(340, 5); // 300 + 20 * 2
  });

  it('moves a field in BEDIT relative to a nonzero block base point without changing stored values', () => {
    const doc = createBlankDocument('Field drawing', 'mm');
    const def = { tag: 'REV', prompt: 'Revision', defaultValue: '?', position: { x: 10, y: 20 }, height: 5, invisible: true };
    doc.blocks.TITLE = { name: 'TITLE', basePoint: { x: 100, y: 200 }, entities: [], attDefs: [def] };
    const copy: InsertEntity = {
      ...makeBaseProps(doc),
      type: 'insert',
      blockName: 'TITLE',
      position: { x: 500, y: 600 },
      scaleX: 2,
      scaleY: 3,
      rotation: Math.PI / 2,
      attributes: { REV: 'A' },
      attributeOverrides: {
        REV: { position: { x: 443, y: 616 }, height: 13, rotation: Math.PI / 2 + 0.2, color: '#334455' },
      },
    };
    const olderCopy = { ...copy, id: 'old-title', attributes: undefined, attributeOverrides: undefined };
    doc.entities = [copy, olderCopy];
    doc.layouts[0].paperEntities = [{ ...copy, id: 'paper-title' }];
    doc.blocks.SHEET_FRAME = { name: 'SHEET_FRAME', basePoint: { x: 0, y: 0 }, entities: [{ ...copy, id: 'nested-title' }] };

    const session = enterBlockEditorSession(doc, 'TITLE')!;
    const label = session.editingEntities[0] as TextEntity;
    expect(label).toMatchObject({ type: 'text', text: 'REV', position: { x: 110, y: 220 }, visible: true });
    label.position = { x: 120, y: 235 };
    label.height = 10;
    label.rotation = Math.PI / 2;
    const saved = saveBlockEditorSession(doc, 'TITLE', session.editingEntities, session.basePoint, undefined, undefined, session.fields);
    expect(saved.blocks.TITLE.entities).toEqual([]);
    expect(saved.blocks.TITLE.attDefs).toEqual([expect.objectContaining({
      ...def,
      position: { x: 20, y: 35 },
      height: 10,
      rotation: Math.PI / 2,
    })]);
    const updated = saved.entities[0] as InsertEntity;
    const override = updated.attributeOverrides?.REV;
    expect(updated.attributes).toEqual({ REV: 'A' });
    expect(override?.position?.x).toBeCloseTo(398);
    expect(override?.position?.y).toBeCloseTo(636);
    expect(override?.height).toBe(26);
    expect(override?.rotation).toBeCloseTo(Math.PI + 0.2);
    expect(override?.color).toBe('#334455');
    expect(saved.entities[1]).toBe(olderCopy);
    expect(saved.layouts[0].paperEntities?.[0]).toMatchObject({ attributes: { REV: 'A' }, attributeOverrides: { REV: override } });
    expect(saved.blocks.SHEET_FRAME.entities[0]).toMatchObject({ attributes: { REV: 'A' }, attributeOverrides: { REV: override } });
    expect(doc.entities[0]).toBe(copy);
    expect(doc.blocks.TITLE.attDefs).toEqual([def]);
  });

  it('does not shift stored attribute positions when saving an untouched field at a fractional base point', () => {
    const doc = createBlankDocument('Field drawing', 'mm');
    const def = { tag: 'REV', prompt: 'Revision', defaultValue: '?', position: { x: 0.2, y: 0.1 }, height: 5 };
    doc.blocks.TITLE = { name: 'TITLE', basePoint: { x: 0.1, y: 0.2 }, entities: [], attDefs: [def] };
    const copy: InsertEntity = {
      ...makeBaseProps(doc), type: 'insert', blockName: 'TITLE', position: { x: 10, y: 20 },
      scaleX: 1, scaleY: 1, rotation: 0, attributes: { REV: 'A' },
      attributeOverrides: { REV: { position: { x: 10.4, y: 20.1 } } },
    };
    doc.entities = [copy];

    const session = enterBlockEditorSession(doc, 'TITLE')!;
    const saved = saveBlockEditorSession(doc, 'TITLE', session.editingEntities, session.basePoint, undefined, undefined, session.fields);
    expect(saved.blocks.TITLE.attDefs?.[0].position).toEqual(def.position);
    expect(saved.entities[0]).toBe(copy);
  });

  it('creates clean standalone WBLOCK documents shifted to (0,0) with used layers & blocks only', () => {
    const doc = createBlankDocument('MasterDrawing', 'mm');
    doc.layers.push(
      {
        name: 'WALLS',
        color: '#ffffff',
        linetype: 'CONTINUOUS',
        lineweight: 0.5,
        visible: true,
        frozen: false,
        locked: false,
        printable: true,
      },
      {
        name: 'UNUSED_LAYER',
        color: '#ff00ff',
        linetype: 'DASHED',
        lineweight: 0.18,
        visible: true,
        frozen: false,
        locked: false,
        printable: true,
      },
    );

    doc.blocks['SUB_FIXTURE'] = {
      name: 'SUB_FIXTURE',
      basePoint: { x: 0, y: 0 },
      entities: [
        {
          ...makeBaseProps(doc),
          layer: 'TEXT',
          type: 'circle',
          center: { x: 0, y: 0 },
          radius: 5,
        },
      ],
    };
    doc.blocks['UNUSED_BLOCK'] = {
      name: 'UNUSED_BLOCK',
      basePoint: { x: 0, y: 0 },
      entities: [],
    };

    const wallLine: LineEntity = {
      ...makeBaseProps(doc),
      id: 'w1',
      layer: 'WALLS',
      type: 'line',
      p1: { x: 500, y: 300 },
      p2: { x: 620, y: 300 },
    };
    const subIns: InsertEntity = {
      ...makeBaseProps(doc),
      id: 'w_ins',
      layer: 'WALLS',
      type: 'insert',
      blockName: 'SUB_FIXTURE',
      position: { x: 550, y: 320 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
    };
    const ignoredLine: LineEntity = {
      ...makeBaseProps(doc),
      id: 'other',
      layer: 'UNUSED_LAYER',
      type: 'line',
      p1: { x: -100, y: -100 },
      p2: { x: -50, y: -50 },
    };
    doc.entities.push(wallLine, subIns, ignoredLine);

    const wdoc = createWBlockDocument(doc, {
      kind: 'selection',
      entityIds: new Set(['w1', 'w_ins']),
      basePoint: { x: 500, y: 300 },
      name: 'ExtractedModule',
    });

    expect(wdoc.name).toBe('ExtractedModule');
    expect(wdoc.entities).toHaveLength(2);
    const shiftedWall = wdoc.entities[0] as LineEntity;
    expect(shiftedWall.p1).toEqual({ x: 0, y: 0 });
    expect(shiftedWall.p2).toEqual({ x: 120, y: 0 });
    const shiftedIns = wdoc.entities[1] as InsertEntity;
    expect(shiftedIns.position).toEqual({ x: 50, y: 20 });

    const layerNames = wdoc.layers.map((l) => l.name);
    expect(layerNames).toContain('0');
    expect(layerNames).toContain('WALLS');
    expect(layerNames).toContain('TEXT');
    expect(layerNames).not.toContain('UNUSED_LAYER');
    expect(layerNames).not.toContain('DIMENSIONS');

    expect(Object.keys(wdoc.blocks)).toEqual(['SUB_FIXTURE']);
    expect(writeDxf(wdoc)).toContain('SECTION');

    // Also verify block-mode WBLOCK shifts block basePoint to (0,0)
    doc.blocks['OFFSET_BLK'] = {
      name: 'OFFSET_BLK',
      basePoint: { x: 40, y: 60 },
      entities: [
        {
          ...makeBaseProps(doc),
          type: 'line',
          p1: { x: 40, y: 60 },
          p2: { x: 90, y: 60 },
        },
      ],
    };
    const blkWDoc = createWBlockDocument(doc, { kind: 'block', blockName: 'OFFSET_BLK' });
    expect((blkWDoc.entities[0] as LineEntity).p1).toEqual({ x: 0, y: 0 });
    expect((blkWDoc.entities[0] as LineEntity).p2).toEqual({ x: 50, y: 0 });
  });

  it('handles XREF attach, XCLIP, reload, XBIND (permanent block + insert), and IMAGECLIP', () => {
    let hostDoc = createBlankDocument('HostPlan', 'mm');
    const refDoc = createBlankDocument('StructuralGrid', 'mm');
    refDoc.layers.push({
      name: 'S-GRID',
      color: '#ff4444',
      linetype: 'CENTER',
      lineweight: 0.18,
      visible: true,
      frozen: false,
      locked: false,
      printable: true,
    });
    refDoc.entities.push({
      ...makeBaseProps(refDoc),
      id: 'grid_1',
      layer: 'S-GRID',
      type: 'line',
      p1: { x: 0, y: 0 },
      p2: { x: 1000, y: 0 },
    });

    // 1. XATTACH
    let xref = createXrefFromDocument(hostDoc, refDoc, 'drawings/struct_grid.dxf', { x: 100, y: 50 }, 1, 0);
    expect(xref.type).toBe('xref');
    expect(xref.name).toBe('struct_grid');
    expect(xref.loaded).toBe(true);
    expect(xref.entities).toHaveLength(1);

    // 2. XCLIP
    const clipPoly = [
      { x: 100, y: 0 },
      { x: 400, y: 0 },
      { x: 400, y: 200 },
      { x: 100, y: 200 },
    ];
    xref = clipXrefEntity(xref, clipPoly);
    expect(xref.clipPolygon).toHaveLength(4);
    const clippedBB = entityBBox(xref, hostDoc);
    expect(clippedBB.maxX).toBeCloseTo(400, 5);
    const unclipped = clipXrefEntity(xref, undefined);
    expect(unclipped.clipPolygon).toBeUndefined();

    hostDoc.entities.push(xref);

    // 3. Reload XREF with updated external drawing
    refDoc.entities.push({
      ...makeBaseProps(refDoc),
      id: 'grid_2',
      layer: 'S-GRID',
      type: 'line',
      p1: { x: 0, y: 500 },
      p2: { x: 1000, y: 500 },
    });
    hostDoc = reloadXrefEntity(hostDoc, xref.id, refDoc);
    expect((hostDoc.entities[0] as typeof xref).entities).toHaveLength(2);

    // 4. XBIND converts XREF into permanent BlockDefinition + InsertEntity & merges bound layer
    hostDoc = bindXrefIntoDocument(hostDoc, xref.id, 'bind');
    expect(hostDoc.entities).toHaveLength(1);
    expect(hostDoc.entities[0].type).toBe('insert');
    const boundInsert = hostDoc.entities[0] as InsertEntity;
    expect(boundInsert.blockName).toBe('struct_grid');
    expect(boundInsert.position).toEqual({ x: 100, y: 50 });
    expect(hostDoc.blocks['struct_grid']).toBeDefined();
    expect(hostDoc.blocks['struct_grid'].entities).toHaveLength(2);
    expect(hostDoc.layers.some((l) => l.name === 'struct_grid$0$S-GRID')).toBe(true);

    // 5. IMAGECLIP
    const img: ImageEntity = {
      ...makeBaseProps(hostDoc),
      type: 'image',
      name: 'site_aerial.png',
      dataUrl: 'data:image/png;base64,AAAA',
      position: { x: 0, y: 0 },
      width: 500,
      height: 400,
      rotation: 0,
      opacity: 1,
    };
    const clippedImg = clipImageEntity(img, [
      { x: 10, y: 10 },
      { x: 200, y: 10 },
      { x: 200, y: 150 },
    ]);
    expect(clippedImg.clipPolygon).toHaveLength(3);
    expect(clipImageEntity(clippedImg, undefined).clipPolygon).toBeUndefined();
  });

  it('provides clean deduplicated CAD blocks in STANDARD_SYMBOL_LIBRARY, excludes half-catalog static fasteners, and keeps backwards-compatible insertLibrarySymbol aliases + ISO 4017 M10', () => {
    expect(STANDARD_SYMBOL_LIBRARY.length).toBeGreaterThanOrEqual(17);

    const ids = new Set(STANDARD_SYMBOL_LIBRARY.map((s) => s.id));
    const expectedIds = [
      'DOOR-SINGLE-90',
      'DOOR-DOUBLE-180',
      'WINDOW-120',
      'WC-TOILET',
      'SINK-BASIN',
      'DESK-CHAIR',
      'SOFA-3SEAT',
      'NORTH-ARROW',
      'BALL-BEARING',
      'SURFACE-FINISH',
      'WELD-FILLET',
      'OUTLET-DUPLEX',
      'SWITCH-SINGLE',
      'LIGHT-CEILING',
      'GROUND-EARTH',
      'SECTION-CALLOUT',
      'REVISION-TAG',
    ];
    for (const reqId of expectedIds) {
      expect(ids.has(reqId)).toBe(true);
    }

    // Half-catalog static fasteners must NOT clutter the visible browse list (parametric STDPART covers M3–M24)
    const allBuiltIn = getAllBuiltInSymbols();
    const allBuiltInIds = new Set(allBuiltIn.map((s) => s.id));
    expect(allBuiltInIds.size).toBe(allBuiltIn.length);
    for (const removedId of [
      'HEX-BOLT-M12',
      'HEX-NUT-M12',
      'MECH-BOLT-M6',
      'MECH-BOLT-M10',
      'MECH-TAPPED-M8',
      'MECH-CBORE-M8',
      'ARCH-DOOR-DOUBLE',
      'PLUMB-TOILET',
      'PLUMB-BASIN',
      'FURN-DESK-OFFICE',
      'FURN-SOFA-3',
      'MECH-WELD-FILLET',
      'ELEC-GROUND',
    ]) {
      expect(allBuiltInIds.has(removedId)).toBe(false);
    }

    // Preserved enhancements on canonical deduplicated symbols
    expect(allBuiltIn.find((s) => s.id === 'DOOR-DOUBLE-180')?.block.autoWipeout).toBe(true);
    expect(allBuiltIn.find((s) => s.id === 'SOFA-3SEAT')?.block.autoWipeout).toBe(true);
    expect(allBuiltIn.find((s) => s.id === 'SOFA-3SEAT')?.category).toBe('Interior');
    expect(allBuiltIn.find((s) => s.id === 'DESK-CHAIR')?.category).toBe('Interior');
    expect(allBuiltIn.find((s) => s.id === 'WC-TOILET')?.category).toBe('Plumbing');
    expect(allBuiltIn.find((s) => s.id === 'SINK-BASIN')?.category).toBe('Plumbing');
    expect(allBuiltIn.find((s) => s.id === 'GROUND-EARTH')?.block.connectionPins?.some((p) => p.id === 'PE')).toBe(true);

    for (const item of STANDARD_SYMBOL_LIBRARY) {
      expect(item.block.entities.length).toBeGreaterThan(0);
      expect(item.block.name).toBe(item.id);
    }

    let doc = createBlankDocument('PaletteInsertTest', 'mm');

    // Insert dynamic DOOR-SINGLE-90
    const doorRes = insertLibrarySymbol(doc, 'DOOR-SINGLE-90', { x: 200, y: 100 }, 1, 0);
    expect(doorRes).not.toBeNull();
    doc = doorRes!.doc;
    expect(doc.blocks['DOOR-SINGLE-90']).toBeDefined();
    expect(doc.blocks['DOOR-SINGLE-90'].dynamicParams?.some((p) => p.kind === 'flip')).toBe(true);
    expect(doc.blocks['DOOR-SINGLE-90'].dynamicParams?.some((p) => p.kind === 'stretch')).toBe(true);

    // Backwards-compatible legacy insertLibrarySymbol: HEX-BOLT-M12 keeps BOM attributes
    const boltRes = insertLibrarySymbol(doc, 'HEX-BOLT-M12', { x: 50, y: 50 }, 1, 0);
    expect(boltRes).not.toBeNull();
    doc = boltRes!.doc;
    const boltIns = doc.entities.find((e) => e.id === boltRes!.insertId) as InsertEntity;
    expect(boltIns.attributes?.PART_NO).toBeDefined();
    expect(boltIns.attributes?.MATERIAL).toBeDefined();
    const resolvedBolt = resolveDynamicInsertEntities(boltIns, doc);
    const boltTexts = resolvedBolt.filter((e): e is TextEntity => e.type === 'text');
    expect(boltTexts.length).toBeGreaterThanOrEqual(2);

    // Backwards-compatible legacy MECH-BOLT-M10 MUST follow ISO 4017 (s = 16 mm -> rCirc = 16 / sqrt(3) ≈ 9.2376, NOT DIN 933 9.81!)
    const m10Res = insertLibrarySymbol(doc, 'MECH-BOLT-M10', { x: 75, y: 50 }, 1, 0);
    expect(m10Res).not.toBeNull();
    doc = m10Res!.doc;
    const m10Hex = doc.blocks['MECH-BOLT-M10'].entities.find((e) => e.type === 'polyline');
    expect(m10Hex?.type).toBe('polyline');
    if (m10Hex?.type === 'polyline') {
      const rCirc = Math.hypot(m10Hex.vertices[0].x, m10Hex.vertices[0].y);
      expect(rCirc).toBeCloseTo(16 / Math.sqrt(3), 3);
    }

    // Backwards-compatible legacy deduplicated alias resolves to canonical block
    const aliasGround = insertLibrarySymbol(doc, 'ELEC-GROUND', { x: 10, y: 10 });
    expect(aliasGround).not.toBeNull();
    doc = aliasGround!.doc;
    expect(doc.blocks['GROUND-EARTH']?.connectionPins?.some((p) => p.id === 'PE')).toBe(true);

    const secRes = insertLibrarySymbol(doc, 'SECTION-CALLOUT', { x: 0, y: 0 });
    expect(secRes).not.toBeNull();
    doc = secRes!.doc;
    const secIns = doc.entities.find((e) => e.id === secRes!.insertId) as InsertEntity;
    expect(secIns.attributes?.SHEET).toBeDefined();
    expect(secIns.attributes?.DETAIL).toBeDefined();

    const revRes = insertLibrarySymbol(doc, 'REVISION-TAG', { x: 30, y: 30 });
    expect(revRes).not.toBeNull();
    doc = revRes!.doc;
    const revIns = doc.entities.find((e) => e.id === revRes!.insertId) as InsertEntity;
    expect(revIns.attributes?.REV).toBeDefined();

    expect(insertLibrarySymbol(doc, 'UNKNOWN-SYMBOL-XYZ', { x: 0, y: 0 })).toBeNull();
  });

  it('supports multi-word search, rotated block bounds, and non-overlapping batch symbol insertion', () => {
    // Multi-word search across name, category, and tags
    const doorMatches = searchSymbolLibrary('single swing', 'Architectural');
    expect(doorMatches.some((s) => s.id === 'DOOR-SINGLE-90')).toBe(true);
    const toiletMatches = searchSymbolLibrary('toilet plan');
    expect(toiletMatches.some((s) => s.id === 'WC-TOILET')).toBe(true);

    // Ellipse-containing block (WC-TOILET) computes accurate positive bounds and swaps dimensions at 90 deg
    const all = getAllBuiltInSymbols();
    const toilet = all.find((s) => s.id === 'WC-TOILET')!;
    const door = all.find((s) => s.id === 'DOOR-SINGLE-90')!;
    const sec = all.find((s) => s.id === 'SECTION-CALLOUT')!;
    expect(toilet).toBeDefined();
    expect(door).toBeDefined();
    expect(sec).toBeDefined();

    const toiletBounds0 = computeBlockLocalBounds(toilet.block, 0, 1);
    const toiletBounds90 = computeBlockLocalBounds(toilet.block, Math.PI / 2, 1);
    expect(toiletBounds0.width).toBeGreaterThan(20);
    expect(toiletBounds0.height).toBeGreaterThan(40);
    expect(toiletBounds90.width).toBeCloseTo(toiletBounds0.height, 0);
    expect(toiletBounds90.height).toBeCloseTo(toiletBounds0.width, 0);

    // Batch insert multiple symbols with quantity > 1 in a non-overlapping row
    const blank = createBlankDocument('BatchPaletteTest', 'mm');
    const rowRes = insertExpandedSymbolsBatch(
      blank,
      [
        { symbol: door, quantity: 2 },
        { symbol: toilet, quantity: 1 },
        { symbol: sec, quantity: 1 },
      ],
      { position: { x: 100, y: 50 }, scale: 1, rotationRad: 0, layout: 'row', gap: 20 },
    );

    expect(rowRes.placedCount).toBe(4);
    expect(rowRes.insertIds).toHaveLength(4);
    expect(rowRes.doc.entities).toHaveLength(4);

    // Verify zero horizontal overlap between consecutive placements
    const inserts = rowRes.doc.entities as InsertEntity[];
    const boxes = inserts.map((ins) => {
      const b = computeBlockLocalBounds(rowRes.doc.blocks[ins.blockName], ins.rotation, ins.scaleX);
      return { minX: ins.position.x + b.minX, maxX: ins.position.x + b.maxX };
    });
    for (let i = 1; i < boxes.length; i++) {
      expect(boxes[i].minX).toBeGreaterThanOrEqual(boxes[i - 1].maxX + 19.5);
    }
    expect(rowRes.nextAnchor.x).toBeGreaterThan(boxes[boxes.length - 1].maxX);

    // Default attributes must be seeded on attributed symbols inside the batch
    const secInsert = inserts[3];
    expect(secInsert.attributes?.DETAIL).toBeDefined();
    expect(secInsert.attributes?.SHEET).toBeDefined();

    // Grid layout wraps cleanly onto a second row below the first
    const gridRes = insertExpandedSymbolsBatch(
      blank,
      [
        { symbol: door, quantity: 2 },
        { symbol: toilet, quantity: 2 },
      ],
      { position: { x: 0, y: 0 }, scale: 1, rotationRad: 0, layout: 'grid', gridColumns: 2, gap: 15 },
    );
    expect(gridRes.placedCount).toBe(4);
    const gridInserts = gridRes.doc.entities as InsertEntity[];
    expect(gridInserts[2].position.y).toBeLessThan(gridInserts[0].position.y);

    // Stack layout places all symbols at the exact anchor point
    const stackRes = insertExpandedSymbolsBatch(
      blank,
      [{ symbol: toilet, quantity: 2 }],
      { position: { x: 42, y: 84 }, scale: 1, rotationRad: 0, layout: 'stack' },
    );
    expect((stackRes.doc.entities[0] as InsertEntity).position).toEqual({ x: 42, y: 84 });
    expect((stackRes.doc.entities[1] as InsertEntity).position).toEqual({ x: 42, y: 84 });
  });
});
