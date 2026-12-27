import { describe, expect, it } from 'vitest';
import {
  createBlankDocument,
  createXrefFromDocument,
  layerDeleteForce,
  layerMerge,
  makeBaseProps,
  planAttributeSync,
  purgeDocument,
  renameNamedObject,
  resolveInsertEntities,
  syncAllBlockAttributes,
  syncBlockAttributes,
  type CadDocument,
  type CadEntity,
  type InsertEntity,
  type Layer,
  type LeaderEntity,
  type XrefEntity,
} from '@core/index';
import { annotationLayerFor, pickDimLayer } from '@core/annotationLayer';
import { commandHistoryLine } from '@core/commandDisplay';
import { loadAppLanguage, type AppLanguage } from '@core/i18n';
import { deserializeProject, serializeProject } from '@export/projectIO';
import { serializeDrawingForFormat } from '@export/batchFileOps';
import { parseDxf } from '@dxf/parser';
import { handleCommandInput, startCommand } from './commandRunner';

const makeLayer = (name: string, extra: Partial<Layer> = {}): Layer => ({
  name,
  color: '#e6edf3',
  linetype: 'CONTINUOUS',
  lineweight: 0.25,
  visible: true,
  frozen: false,
  locked: false,
  printable: true,
  ...extra,
});

const makeLine = (id: string, layer: string, y = 0): CadEntity => ({
  id,
  type: 'line',
  layer,
  color: 'BYLAYER',
  linetype: 'BYLAYER',
  lineweight: -1,
  ltscale: 1,
  visible: true,
  p1: { x: 0, y },
  p2: { x: 50, y },
});

const roundTripF2d = (doc: CadDocument): CadDocument =>
  deserializeProject(serializeProject(doc), `${doc.name}.f2d`);

const roundTripDxf = (doc: CadDocument): CadDocument =>
  parseDxf(new TextDecoder().decode(serializeDrawingForFormat(doc, 'dxf').bytes), `${doc.name}.dxf`);

describe('oprydning-xref-01: PURGE keeps leader blocks, nested leader blocks, and dimLayer', () => {
  it('keeps blocks referenced by leaders in model, paper, trace, and nested blocks, plus empty settings.dimLayer', () => {
    const doc = createBlankDocument('PurgeLeaderDimLayer', 'mm');
    doc.currentLayer = '0';
    doc.layers = [
      makeLayer('0'),
      makeLayer('DIMS', { color: '#38bdf8' }),
      makeLayer('LEADER_BLK_LAYER', { color: '#22c55e' }),
      makeLayer('SUB_BLK_LAYER', { color: '#f59e0b' }),
      makeLayer('ATT_LAYER', { color: '#a855f7' }),
      makeLayer('FILTER_LAYER', { color: '#06b6d4' }),
      makeLayer('UNUSED_LAYER', { color: '#94a3b8' }),
    ];
    doc.settings = { ...doc.settings, dimLayer: 'dims' };

    doc.blocks = {
      TAG_BUBBLE: {
        name: 'TAG_BUBBLE',
        basePoint: { x: 0, y: 0 },
        entities: [makeLine('tb1', 'LEADER_BLK_LAYER', 0)],
        attDefs: [{ tag: 'NO', prompt: 'Number', defaultValue: '1', position: { x: 0, y: 0 }, height: 2.5, layer: 'ATT_LAYER' }],
      },
      PAPER_TAG: {
        name: 'PAPER_TAG',
        basePoint: { x: 0, y: 0 },
        entities: [makeLine('pt1', '0', 0)],
      },
      TRACE_TAG: {
        name: 'TRACE_TAG',
        basePoint: { x: 0, y: 0 },
        entities: [makeLine('tt1', '0', 0)],
      },
      SUB_SYM: {
        name: 'SUB_SYM',
        basePoint: { x: 0, y: 0 },
        entities: [makeLine('ss1', 'SUB_BLK_LAYER', 0)],
      },
      NESTED_TAG: {
        name: 'NESTED_TAG',
        basePoint: { x: 0, y: 0 },
        entities: [
          {
            ...makeBaseProps(doc),
            id: 'sub_ins',
            type: 'insert',
            blockName: 'SUB_SYM',
            position: { x: 0, y: 0 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
          } as InsertEntity,
        ],
      },
      OUTER_HOST: {
        name: 'OUTER_HOST',
        basePoint: { x: 0, y: 0 },
        entities: [
          {
            ...makeBaseProps(doc),
            id: 'nested_ldr',
            type: 'leader',
            points: [{ x: 0, y: 0 }, { x: 10, y: 10 }],
            text: 'N',
            textHeight: 2.5,
            blockName: 'NESTED_TAG',
          } as LeaderEntity,
        ],
      },
      UNUSED_BLK: {
        name: 'UNUSED_BLK',
        basePoint: { x: 0, y: 0 },
        entities: [makeLine('u1', 'UNUSED_LAYER', 0)],
      },
    };

    doc.entities.push(
      {
        ...makeBaseProps(doc),
        id: 'ldr_model',
        type: 'leader',
        points: [{ x: 0, y: 0 }, { x: 20, y: 20 }],
        text: 'T1',
        textHeight: 3,
        blockName: 'TAG_BUBBLE',
      } as LeaderEntity,
      {
        ...makeBaseProps(doc),
        id: 'outer_ins',
        type: 'insert',
        blockName: 'OUTER_HOST',
        position: { x: 0, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
      } as InsertEntity,
      {
        ...makeBaseProps(doc),
        id: 'tbl_filter',
        type: 'table',
        position: { x: 0, y: 0 },
        rows: 1,
        cols: 1,
        colWidths: [20],
        rowHeights: [8],
        cells: [['ID']],
        textHeight: 2.5,
        worksheetBinding: { filterLayer: 'FILTER_LAYER', columns: ['id'], bidirectional: false, rowEntityIds: [] },
      } as CadEntity,
    );
    doc.layouts[0].paperEntities = [
      {
        ...makeBaseProps(doc),
        id: 'ldr_paper',
        type: 'leader',
        points: [{ x: 0, y: 0 }, { x: 10, y: 5 }],
        text: 'P1',
        textHeight: 2.5,
        blockName: 'PAPER_TAG',
      } as LeaderEntity,
    ];
    doc.traces = [
      {
        id: 'tr1',
        name: 'Markup',
        author: 'Tester',
        createdAt: new Date().toISOString(),
        visible: true,
        entities: [
          {
            ...makeBaseProps(doc),
            id: 'ldr_trace',
            type: 'leader',
            points: [{ x: 0, y: 0 }, { x: 5, y: 5 }],
            text: 'R1',
            textHeight: 2.5,
            blockName: 'TRACE_TAG',
          } as LeaderEntity,
        ],
      },
    ];

    const res = startCommand('PURGE', doc, new Set());
    expect(res.pushUndo).toBe(true);
    expect(res.docPatch).toBeDefined();
    const after = res.docPatch!(doc);

    // Original doc untouched (1 Undo step restores everything).
    expect(doc.blocks.UNUSED_BLK).toBeDefined();
    expect(doc.layers.some((l) => l.name === 'UNUSED_LAYER')).toBe(true);

    // Used blocks and layers kept, unused removed.
    expect(after.blocks.TAG_BUBBLE).toBeDefined();
    expect(after.blocks.PAPER_TAG).toBeDefined();
    expect(after.blocks.TRACE_TAG).toBeDefined();
    expect(after.blocks.NESTED_TAG).toBeDefined();
    expect(after.blocks.SUB_SYM).toBeDefined();
    expect(after.blocks.OUTER_HOST).toBeDefined();
    expect(after.blocks.UNUSED_BLK).toBeUndefined();

    const keptLayers = new Set(after.layers.map((l) => l.name));
    expect(keptLayers.has('DIMS')).toBe(true);
    expect(keptLayers.has('LEADER_BLK_LAYER')).toBe(true);
    expect(keptLayers.has('SUB_BLK_LAYER')).toBe(true);
    expect(keptLayers.has('ATT_LAYER')).toBe(true);
    expect(keptLayers.has('FILTER_LAYER')).toBe(true);
    expect(keptLayers.has('UNUSED_LAYER')).toBe(false);

    // Round-trip .f2d and DXF preserve the kept block and dimLayer.
    const f2d = roundTripF2d(after);
    expect(f2d.blocks.TAG_BUBBLE).toBeDefined();
    expect(f2d.blocks.NESTED_TAG).toBeDefined();
    expect(f2d.blocks.SUB_SYM).toBeDefined();
    expect((f2d.entities.find((e) => e.id === 'ldr_model') as LeaderEntity | undefined)?.blockName).toBe('TAG_BUBBLE');
    expect(f2d.layers.some((l) => l.name === 'DIMS')).toBe(true);
    expect(f2d.settings.dimLayer).toBe('dims');

    const dxf = roundTripDxf(after);
    expect(dxf.blocks.TAG_BUBBLE).toBeDefined();
    expect(dxf.layers.some((l) => l.name === 'DIMS')).toBe(true);
    expect(dxf.settings.dimLayer?.toUpperCase()).toBe('DIMS');
  });

  it('does not block purging an empty host layer only because a modern Xref has its own layer of the same name', () => {
    const refDoc = createBlankDocument('Ref', 'mm');
    refDoc.layers = [makeLayer('0'), makeLayer('Walls', { color: '#ef4444' })];
    refDoc.entities = [makeLine('r1', 'Walls', 0)];

    const host = createBlankDocument('Host', 'mm');
    host.layers = [makeLayer('0'), makeLayer('Walls', { color: '#38bdf8' })];
    host.entities = [createXrefFromDocument(host, refDoc, 'ref.f2d', { x: 0, y: 0 })];

    const purged = purgeDocument(host);
    expect(purged.removedLayers).toContain('Walls');
    const xr = purged.doc.entities.find((e) => e.type === 'xref') as XrefEntity;
    expect(xr.layers?.some((l) => l.name === 'Walls')).toBe(true);
    expect(xr.entities.map((e) => e.layer)).toEqual(['Walls']);
  });
});

describe('oprydning-xref-01: RENAME updates settings.dimLayer and tolerance styleName without touching Xrefs', () => {
  it('updates settings.dimLayer on layer rename and preserves across .f2d and DXF round-trips', () => {
    const doc = createBlankDocument('RenameDimLayer', 'mm');
    doc.layers = [makeLayer('0'), makeLayer('DIMS', { color: '#38bdf8' }), makeLayer('Walls', { color: '#22c55e' })];
    doc.currentLayer = '0';
    doc.settings = { ...doc.settings, dimLayer: 'DIMS' };

    const refDoc = createBlankDocument('Ref', 'mm');
    refDoc.layers = [makeLayer('0'), makeLayer('DIMS', { color: '#ef4444' })];
    refDoc.entities = [makeLine('xr_dim', 'DIMS', 10)];
    doc.entities.push(createXrefFromDocument(doc, refDoc, 'ref.f2d', { x: 0, y: 0 }));

    // Execute via RENAME command for single-step Undo verification
    const s0 = startCommand('RENAME', doc, new Set());
    const s1 = handleCommandInput(s0.nextState!, 'L', doc, null, 2);
    const s2 = handleCommandInput(s1.nextState!, 'dims', doc, null, 2);
    const s3 = handleCommandInput(s2.nextState!, 'MAAL', doc, null, 2);
    expect(s3.pushUndo).toBe(true);
    expect(s3.docPatch).toBeDefined();

    const after = s3.docPatch!(doc);
    // Original doc untouched (Undo restores DIMS)
    expect(doc.settings.dimLayer).toBe('DIMS');
    expect(after.settings.dimLayer).toBe('MAAL');
    expect(pickDimLayer(after)).toMatchObject({ layer: 'MAAL', why: 'chosen' });
    expect(annotationLayerFor(after, 'dim')).toBe('MAAL');

    // Xref's own DIMS layer and entities are untouched!
    const xr = after.entities.find((e) => e.type === 'xref') as XrefEntity;
    expect(xr.layers?.map((l) => l.name)).toContain('DIMS');
    expect(xr.entities[0].layer).toBe('DIMS');

    // Round-trip .f2d and DXF
    const f2d = roundTripF2d(after);
    expect(f2d.settings.dimLayer).toBe('MAAL');
    expect(pickDimLayer(f2d).layer).toBe('MAAL');

    const dxf = roundTripDxf(after);
    expect(dxf.settings.dimLayer).toBe('MAAL');
    expect(pickDimLayer(dxf).layer).toBe('MAAL');
  });

  it('updates tolerance.styleName when renaming a dimension style', () => {
    const doc = createBlankDocument('RenameDimStyleTol', 'mm');
    const cur = doc.dimStyle.name;
    doc.entities.push({
      ...makeBaseProps(doc),
      id: 'tol1',
      type: 'tolerance',
      position: { x: 10, y: 10 },
      height: 5,
      symbol: 'position',
      diameterSymbol: true,
      toleranceValue: '0.05',
      materialCondition: 'M',
      datum1: 'A',
      styleName: cur,
    } as CadEntity);

    const res = renameNamedObject(doc, 'dimstyle', cur, 'ISO_RENAMED');
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.doc.entities.find((e) => e.id === 'tol1')).toMatchObject({ styleName: 'ISO_RENAMED' });
  });
});

describe('oprydning-xref-01: LAYDEL and LAYMRG never touch Xref objects, note matching Xref layers, and count accurately', () => {
  function hostWithSameLayerXref(): CadDocument {
    const refDoc = createBlankDocument('RefPlan', 'mm');
    refDoc.layers = [makeLayer('0'), makeLayer('Walls', { color: '#ef4444' })];
    refDoc.entities = [
      makeLine('xr1', 'Walls', 0),
      makeLine('xr2', 'Walls', 10),
      makeLine('xr3', 'Walls', 20),
    ];

    const doc = createBlankDocument('HostPlan', 'mm');
    doc.layers = [makeLayer('0'), makeLayer('Walls', { color: '#38bdf8' }), makeLayer('Arch', { color: '#22c55e' })];
    doc.currentLayer = '0';
    doc.settings = { ...doc.settings, dimLayer: 'Walls' };
    doc.blocks = {
      WALL_BLK: {
        name: 'WALL_BLK',
        basePoint: { x: 0, y: 0 },
        entities: [makeLine('blk_w', 'Walls', 5)],
        attDefs: [{ tag: 'T', prompt: 'P', defaultValue: 'V', position: { x: 0, y: 0 }, height: 2, layer: 'Walls' }],
      },
    };
    const xref = createXrefFromDocument(doc, refDoc, 'RefPlan.f2d', { x: 100, y: 0 });
    doc.entities = [
      makeLine('h1', 'Walls', 0),
      makeLine('h2', 'Walls', 50),
      makeLine('a1', 'Arch', 100),
      {
        ...makeBaseProps(doc),
        id: 'ins_w',
        type: 'insert',
        layer: '0',
        blockName: 'WALL_BLK',
        position: { x: 0, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        attributeOverrides: { T: { layer: 'Walls' } },
      } as InsertEntity,
      xref,
    ];
    doc.layouts[0].paperEntities = [makeLine('p1', 'Walls', 0)];
    doc.traces = [
      {
        id: 'tr1',
        name: 'Trace',
        author: 'A',
        createdAt: new Date().toISOString(),
        visible: true,
        entities: [makeLine('tr_w', 'Walls', 0)],
      },
    ];
    return doc;
  }

  it('LAYDEL deletes host Walls objects (including inside host blocks) but leaves Xref Walls objects untouched and logs a short note', () => {
    const doc = hostWithSameLayerXref();
    const beforeXrIds = (doc.entities.find((e) => e.type === 'xref') as XrefEntity).entities.map((e) => e.id);
    const ask = startCommand('LAYDEL', doc, new Set(['h1']));
    expect(ask.docPatch).toBeUndefined();
    expect(ask.nextState?.mode).toBe('LAYDEL_CHOICE');
    const res = handleCommandInput(ask.nextState!, 'D', doc, null, 2);
    expect(res.pushUndo).toBe(true);
    expect(res.docPatch).toBeDefined();
    expect(res.logs?.some((l) => /attached reference/i.test(l) && l.includes('Walls'))).toBe(true);

    const after = res.docPatch!(doc);
    // Original doc untouched (1 Undo step)
    expect(doc.layers.some((l) => l.name === 'Walls')).toBe(true);
    expect(doc.entities.filter((e) => e.layer === 'Walls').length).toBe(2);

    // Host objects on Walls deleted
    expect(after.layers.some((l) => l.name === 'Walls')).toBe(false);
    expect(after.entities.some((e) => e.id === 'h1' || e.id === 'h2')).toBe(false);
    expect(after.blocks.WALL_BLK.entities).toHaveLength(0);
    expect(after.blocks.WALL_BLK.attDefs?.[0].layer).toBe('0');
    expect((after.entities.find((e) => e.id === 'ins_w') as InsertEntity).attributeOverrides?.T.layer).toBe('0');
    expect(after.layouts[0].paperEntities).toHaveLength(0);
    expect(after.traces?.[0].entities).toHaveLength(0);

    // Xref untouched!
    const xr = after.entities.find((e) => e.type === 'xref') as XrefEntity;
    expect(xr).toBeDefined();
    expect(xr.entities.map((e) => e.id)).toEqual(beforeXrIds);
    expect(xr.entities.every((e) => e.layer === 'Walls')).toBe(true);
    expect(xr.layers?.some((l) => l.name === 'Walls')).toBe(true);

    // .f2d & DXF round-trip
    const f2d = roundTripF2d(after);
    const f2dXr = f2d.entities.find((e) => e.type === 'xref') as XrefEntity;
    expect(f2dXr.entities).toHaveLength(3);
    expect(f2dXr.entities.every((e) => e.layer === 'Walls')).toBe(true);

    const dxf = roundTripDxf(after);
    const dxfXr = dxf.entities.find((e) => e.type === 'xref') as XrefEntity;
    expect(dxfXr).toBeDefined();
    expect(dxfXr.entities).toHaveLength(3);
    expect(dxfXr.entities.every((e) => e.layer === 'Walls')).toBe(true);
  });

  it('LAYMRG counts only host objects (including trace/paper/host blocks), notes matching Xref layer, and leaves Xref untouched', () => {
    const doc = hostWithSameLayerXref();
    const beforeXrIds = (doc.entities.find((e) => e.type === 'xref') as XrefEntity).entities.map((e) => e.id);
    const s0 = startCommand('LAYMRG', doc, new Set(['h1']));
    const asked = handleCommandInput(s0.nextState!, 'Arch', doc, null, 2);

    // Count: h1 + h2 (model) + p1 (paper) + tr_w (trace) = 4 in the drawing, 1 inside a block definition (NOT +3 from Xref!)
    expect(asked.nextState?.prompt).toContain('4 in the drawing, 1 inside a block definition');
    expect(asked.logs?.some((l) => /attached reference/i.test(l) && l.includes('Walls'))).toBe(true);

    const done = handleCommandInput(asked.nextState!, 'Y', doc, null, 2);
    expect(done.pushUndo).toBe(true);
    const after = done.docPatch!(doc);

    // Host objects moved to Arch, settings.dimLayer follows to Arch
    expect(after.layers.some((l) => l.name === 'Walls')).toBe(false);
    expect(after.entities.find((e) => e.id === 'h1')?.layer).toBe('Arch');
    expect(after.entities.find((e) => e.id === 'h2')?.layer).toBe('Arch');
    expect(after.blocks.WALL_BLK.entities[0].layer).toBe('Arch');
    expect(after.blocks.WALL_BLK.attDefs?.[0].layer).toBe('Arch');
    expect((after.entities.find((e) => e.id === 'ins_w') as InsertEntity).attributeOverrides?.T.layer).toBe('Arch');
    expect(after.layouts[0].paperEntities?.[0].layer).toBe('Arch');
    expect(after.traces?.[0].entities[0].layer).toBe('Arch');
    expect(after.settings.dimLayer).toBe('Arch');

    // Xref untouched!
    const xr = after.entities.find((e) => e.type === 'xref') as XrefEntity;
    expect(xr.entities.map((e) => e.id)).toEqual(beforeXrIds);
    expect(xr.entities.every((e) => e.layer === 'Walls')).toBe(true);
    expect(xr.layers?.some((l) => l.name === 'Walls')).toBe(true);

    // Round-trip .f2d & DXF
    const f2d = roundTripF2d(after);
    const f2dXr = f2d.entities.find((e) => e.type === 'xref') as XrefEntity;
    expect(f2dXr.entities.every((e) => e.layer === 'Walls')).toBe(true);
    expect(f2d.settings.dimLayer).toBe('Arch');

    const dxf = roundTripDxf(after);
    const dxfXr = dxf.entities.find((e) => e.type === 'xref') as XrefEntity;
    expect(dxfXr.entities.every((e) => e.layer === 'Walls')).toBe(true);
    expect(dxf.settings.dimLayer).toBe('Arch');
  });

  it('LAYMRG moves an Xref insertion placed on source layer without modifying its internal entities', () => {
    const doc = hostWithSameLayerXref();
    const xrIdx = doc.entities.findIndex((e) => e.type === 'xref');
    doc.entities[xrIdx] = { ...doc.entities[xrIdx], layer: 'Walls' };

    const after = layerMerge(doc, 'Walls', 'Arch');
    const xr = after.entities.find((e) => e.type === 'xref') as XrefEntity;
    expect(xr.layer).toBe('Arch');
    expect(xr.entities.every((e) => e.layer === 'Walls')).toBe(true);

    // Direct layerDeleteForce also never touches internal entities of an Xref on another layer
    const docOn0 = hostWithSameLayerXref();
    const afterDel = layerDeleteForce(docOn0, 'Walls');
    const xrDel = afterDel.entities.find((e) => e.type === 'xref') as XrefEntity;
    expect(xrDel.entities).toHaveLength(3);
    expect(xrDel.entities.every((e) => e.layer === 'Walls')).toBe(true);
  });

  it('translates the Xref-unchanged history lines in every UI language', async () => {
    const langs: AppLanguage[] = ['da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'];
    await Promise.all(langs.map((l) => loadAppLanguage(l)));
    const doc = hostWithSameLayerXref();
    const laydel = handleCommandInput(startCommand('LAYDEL', doc, new Set(['h1'])).nextState!, 'D', doc, null, 2);
    const laydelNote = laydel.logs!.find((l) => /attached reference/i.test(l))!;
    const laymrg = handleCommandInput(startCommand('LAYMRG', doc, new Set(['h1'])).nextState!, 'Arch', doc, null, 2);
    const laymrgNote = laymrg.logs!.find((l) => /attached reference/i.test(l))!;

    for (const lang of langs) {
      const td = commandHistoryLine(laydelNote, lang);
      const tm = commandHistoryLine(laymrgNote, lang);
      expect(td, `LAYDEL ${lang}`).not.toBe(laydelNote);
      expect(td, `LAYDEL ${lang}`).toContain('Walls');
      expect(tm, `LAYMRG ${lang}`).not.toBe(laymrgNote);
      expect(tm, `LAYMRG ${lang}`).toContain('Walls');
    }
  });
});

describe('oprydning-xref-01: ATTSYNC syncs nested inserts, preserves values, and skips Xref blocks', () => {
  function nestedAttDoc(): CadDocument {
    const doc = createBlankDocument('NestedAttSync', 'mm');
    doc.blocks = {
      INNER: {
        name: 'INNER',
        basePoint: { x: 0, y: 0 },
        entities: [makeLine('il1', '0', 0)],
        attDefs: [
          { tag: 'ID', prompt: 'ID', defaultValue: 'DEFAULT-ID', position: { x: 0, y: 5 }, height: 3 },
          { tag: 'NEW_FIELD', prompt: 'New', defaultValue: 'NEW-DEF', position: { x: 0, y: 10 }, height: 3 },
        ],
      },
      OUTER: {
        name: 'OUTER',
        basePoint: { x: 0, y: 0 },
        entities: [
          {
            ...makeBaseProps(doc),
            id: 'nested_inner',
            type: 'insert',
            blockName: 'INNER',
            position: { x: 10, y: 0 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            attributes: { ID: 'CUSTOM-NESTED', OBSOLETE: 'DROP_ME' },
          } as InsertEntity,
        ],
      },
      XREF_DEF: {
        name: 'XREF_DEF',
        basePoint: { x: 0, y: 0 },
        xref: { path: 'ext.dxf' },
        entities: [
          {
            ...makeBaseProps(doc),
            id: 'xref_blk_inner',
            type: 'insert',
            blockName: 'INNER',
            position: { x: 0, y: 0 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            attributes: { ID: 'XREF-BLK-KEEP' },
          } as InsertEntity,
        ],
      },
      XREF_TARGET: {
        name: 'XREF_TARGET',
        basePoint: { x: 0, y: 0 },
        xref: { path: 'ext2.dxf' },
        entities: [makeLine('xt1', '0', 0)],
        attDefs: [{ tag: 'REF_TAG', prompt: 'Ref', defaultValue: 'REF-DEF', position: { x: 0, y: 0 }, height: 3 }],
      },
    };
    doc.entities = [
      // Top-level copy of INNER is already synced! Only the nested copy inside OUTER is outdated.
      {
        ...makeBaseProps(doc),
        id: 'top_inner',
        type: 'insert',
        blockName: 'INNER',
        position: { x: 0, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        attributes: { ID: 'TOP-1', NEW_FIELD: 'TOP-NEW' },
      } as InsertEntity,
      {
        ...makeBaseProps(doc),
        id: 'top_outer',
        type: 'insert',
        blockName: 'OUTER',
        position: { x: 100, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
      } as InsertEntity,
      // Insert referencing an Xref block definition must NOT be synced.
      {
        ...makeBaseProps(doc),
        id: 'top_xref_target',
        type: 'insert',
        blockName: 'XREF_TARGET',
        position: { x: 200, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        attributes: {},
      } as InsertEntity,
      // Attached XrefEntity containing an InsertEntity of INNER must NOT be synced.
      {
        ...makeBaseProps(doc),
        id: 'attached_xref',
        type: 'xref',
        name: 'ExtRef',
        fileName: 'ext.f2d',
        position: { x: 300, y: 0 },
        scaleX: 1,
        scaleY: 1,
        rotation: 0,
        opacity: 1,
        loaded: true,
        entities: [
          {
            ...makeBaseProps(doc),
            id: 'xref_ent_inner',
            type: 'insert',
            blockName: 'INNER',
            position: { x: 0, y: 0 },
            scaleX: 1,
            scaleY: 1,
            rotation: 0,
            attributes: { ID: 'XREF-ENT-KEEP' },
          } as InsertEntity,
        ],
      } as XrefEntity,
    ];
    return doc;
  }

  it('detects outdated nested copies, syncs them while preserving values, leaves Xref blocks untouched, and reports up-to-date only after sync', () => {
    const doc = nestedAttDoc();

    const plan = planAttributeSync(doc);
    expect(plan).toEqual([
      expect.objectContaining({
        blockName: 'INNER',
        insertCount: 2,
        outdatedInsertIds: ['nested_inner'],
        missingTags: ['NEW_FIELD'],
        obsoleteTags: ['OBSOLETE'],
      }),
    ]);

    // ATTSYNC must NOT say "nothing to sync" when a nested copy is out of date!
    const beforeCmd = startCommand('ATTSYNC', doc, new Set());
    expect(beforeCmd.openDialog).toBe('attributes');
    expect(beforeCmd.dialogTab).toBe('sync');
    expect(beforeCmd.logs?.[0]).not.toContain('nothing to sync');

    // Sync via syncAllBlockAttributes (1 doc change = 1 Undo step)
    const synced = syncAllBlockAttributes(doc);
    // Original doc untouched (Undo restores everything)
    expect((doc.blocks.OUTER.entities[0] as InsertEntity).attributes).toEqual({ ID: 'CUSTOM-NESTED', OBSOLETE: 'DROP_ME' });

    // Nested copy updated with NEW_FIELD default, OBSOLETE dropped, CUSTOM-NESTED preserved!
    const nestedAfter = synced.blocks.OUTER.entities[0] as InsertEntity;
    expect(nestedAfter.attributes).toEqual({ ID: 'CUSTOM-NESTED', NEW_FIELD: 'NEW-DEF' });

    // Top-level copy preserved
    expect((synced.entities.find((e) => e.id === 'top_inner') as InsertEntity).attributes).toEqual({ ID: 'TOP-1', NEW_FIELD: 'TOP-NEW' });

    // Xref block definition and attached XrefEntity untouched!
    expect((synced.blocks.XREF_DEF.entities[0] as InsertEntity).attributes).toEqual({ ID: 'XREF-BLK-KEEP' });
    expect((synced.entities.find((e) => e.id === 'top_xref_target') as InsertEntity).attributes).toEqual({});
    const xrAfter = synced.entities.find((e) => e.id === 'attached_xref') as XrefEntity;
    expect((xrAfter.entities[0] as InsertEntity).attributes).toEqual({ ID: 'XREF-ENT-KEEP' });

    // Calling syncBlockAttributes directly on an Xref block definition is a no-op
    expect(syncBlockAttributes(synced, 'XREF_TARGET')).toBe(synced);

    // Resolved entities of OUTER include both preserved and synced attribute texts
    const resolvedOuter = resolveInsertEntities(synced.entities.find((e) => e.id === 'top_outer') as InsertEntity, synced);
    const texts = resolvedOuter.filter((e) => e.type === 'text').map((e) => e.text);
    expect(texts).toContain('CUSTOM-NESTED');
    expect(texts).toContain('NEW-DEF');

    // Now everything is in sync, so ATTSYNC says nothing to sync!
    expect(planAttributeSync(synced)).toEqual([]);
    const afterCmd = startCommand('ATTSYNC', synced, new Set());
    expect(afterCmd.openDialog).toBeUndefined();
    expect(afterCmd.logs).toEqual(['ATTSYNC: All block copies already have every field — nothing to sync.']);

    // .f2d & DXF round-trip preserve nested synced attributes
    const f2d = roundTripF2d(synced);
    expect((f2d.blocks.OUTER.entities[0] as InsertEntity).attributes).toEqual({ ID: 'CUSTOM-NESTED', NEW_FIELD: 'NEW-DEF' });
    expect(planAttributeSync(f2d)).toEqual([]);

    const dxf = roundTripDxf(synced);
    const dxfNested = dxf.blocks.OUTER?.entities.find((e) => e.type === 'insert') as InsertEntity | undefined;
    expect(dxfNested?.attributes).toEqual({ ID: 'CUSTOM-NESTED', NEW_FIELD: 'NEW-DEF' });
    expect(planAttributeSync(dxf)).toEqual([]);
  });
});
