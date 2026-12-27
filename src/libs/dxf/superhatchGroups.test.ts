import { describe, expect, it } from 'vitest';
import {
  cloneEntity,
  cloneEntitySetWithRemap,
  createBlankDocument,
  createId,
  DEFAULT_SUPERHATCH_OPTIONS,
  makeBaseProps,
  translateEntity,
  type ArcTextEntity,
  type BlockDefinition,
  type CadDocument,
  type DimensionEntity,
  type GradientEntity,
  type InsertEntity,
  type LeaderEntity,
  type LineEntity,
  type MLineEntity,
  type PolylineEntity,
  type RegionEntity,
  type TableEntity,
  type XrefEntity,
} from '@core/index';
import { loadAppLanguage } from '@core/i18n';
import { scalePayloadForUnits } from '@core/pasteUnits';
import { parseDwg, writeDwgR2000 } from '@dwg/index';
import { applySuperHatchFill } from '../../engine/v3Commands';
import { deserializeProject } from '../export/projectIO';
import { dxfExportNotes, saveDetail } from '../export/saveNotice';
import { createETransmitPackageWithListing } from '../export/zipPackager';
import { parseDxfWithStats } from './parser';
import { inspectDxfExport, writeDxf } from './writer';

type Pair = { code: number; value: string };

function pairs(text: string): Pair[] {
  const rows = text.replace(/\r/g, '').split('\n');
  const out: Pair[] = [];
  for (let i = 0; i + 1 < rows.length; i += 2) {
    out.push({ code: Number(rows[i].trim()), value: rows[i + 1].trim() });
  }
  return out;
}

function records(text: string, kind: string): Pair[][] {
  const all = pairs(text);
  const out: Pair[][] = [];
  for (let i = 0; i < all.length; i++) {
    if (all[i].code !== 0 || all[i].value !== kind) continue;
    const rec: Pair[] = [];
    for (let j = i + 1; j < all.length && all[j].code !== 0; j++) rec.push(all[j]);
    out.push(rec);
  }
  return out;
}

const val = (rec: Pair[], code: number) => rec.find((p) => p.code === code)?.value;
const vals = (rec: Pair[], code: number) => rec.filter((p) => p.code === code).map((p) => p.value);

function dictionary(text: string, handle: string): [string, string][] {
  const rec = records(text, 'DICTIONARY').find((r) => val(r, 5) === handle);
  if (!rec) return [];
  const out: [string, string][] = [];
  for (let i = 0; i < rec.length; i++) if (rec[i].code === 3) out.push([rec[i].value, rec[i + 1].value]);
  return out;
}

function rootEntry(text: string, name: string): string | undefined {
  const root = records(text, 'DICTIONARY').find((r) => val(r, 330) === '0');
  return root && dictionary(text, val(root, 5)!).find(([n]) => n === name)?.[1];
}

/** A synthetic tile block containing lines, a circle, and an arc (so edge clipping splits into multiple primitives). */
function makeTileBlock(name = 'TILE_ARC', size = 20): BlockDefinition {
  const base = makeBaseProps(createBlankDocument());
  return {
    name,
    basePoint: { x: 0, y: 0 },
    entities: [
      { ...base, id: `${name}_b`, type: 'line', layer: '0', p1: { x: 0, y: 0 }, p2: { x: size, y: 0 } },
      { ...base, id: `${name}_r`, type: 'line', layer: '0', p1: { x: size, y: 0 }, p2: { x: size, y: size } },
      { ...base, id: `${name}_t`, type: 'line', layer: '0', p1: { x: size, y: size }, p2: { x: 0, y: size } },
      { ...base, id: `${name}_l`, type: 'line', layer: '0', p1: { x: 0, y: size }, p2: { x: 0, y: 0 } },
      { ...base, id: `${name}_c`, type: 'circle', layer: '0', center: { x: size / 2, y: size / 2 }, radius: size * 0.35 },
      { ...base, id: `${name}_a`, type: 'arc', layer: '0', center: { x: 0, y: 0 }, radius: size * 0.6, startAngle: 0, endAngle: Math.PI / 2 },
    ],
  };
}

function rectLoop(x0: number, y0: number, x1: number, y1: number) {
  return [
    { x: x0, y: y0 },
    { x: x1, y: y0 },
    { x: x1, y: y1 },
    { x: x0, y: y1 },
  ];
}

function makeSuperHatchDoc(units: 'mm' | 'in' = 'mm'): { doc: CadDocument; boundaryId: string; wholeCount: number; cutCount: number } {
  const scale = units === 'in' ? 1 / 25.4 : 1;
  const doc = createBlankDocument('SuperHatchTest', units);
  const tileSize = 20 * scale;
  const block = makeTileBlock('TILE_ARC', tileSize);
  doc.blocks = { ...doc.blocks, [block.name]: block };
  // Non-multiple of tileSize so edge tiles are guaranteed to be clipped (`cut > 0`, `whole > 0`).
  const boundary: PolylineEntity = {
    ...makeBaseProps(doc),
    id: 'boundary_rect',
    type: 'polyline',
    closed: true,
    vertices: rectLoop(0, 0, 52 * scale, 33 * scale),
  };
  doc.entities = [boundary];
  const res = applySuperHatchFill(
    doc,
    [boundary.vertices],
    { ...DEFAULT_SUPERHATCH_OPTIONS, items: [block.name], spacingX: 0, spacingY: 0, edge: 'cut' },
    {},
  );
  expect(res.docPatch).toBeTruthy();
  const filled = res.docPatch!(doc);
  const inserts = filled.entities.filter((e): e is InsertEntity => e.type === 'insert');
  const wholeCount = inserts.filter((i) => !i.clipPolygon?.length).length;
  const cutCount = inserts.filter((i) => Boolean(i.clipPolygon?.length)).length;
  expect(wholeCount).toBeGreaterThan(0);
  expect(cutCount).toBeGreaterThan(0);
  return { doc: filled, boundaryId: boundary.id, wholeCount, cutCount };
}

const reopenDxf = (doc: CadDocument, xrefsAsBlocks = true) =>
  parseDxfWithStats(writeDxf(doc, { xrefsAsBlocks }), doc.name).doc;

describe('DXF group preservation for SUPERHATCH and multi-record entities (Requirement A)', () => {
  it('keeps ALL whole and cut SUPERHATCH edge tiles inside SUPERHATCH_1 across save and reopen twice', () => {
    const { doc, wholeCount, cutCount } = makeSuperHatchDoc('mm');
    const dxf1 = writeDxf(doc, { xrefsAsBlocks: true });
    const dict = rootEntry(dxf1, 'ACAD_GROUP')!;
    const groupEntry = dictionary(dxf1, dict).find(([name]) => name === 'SUPERHATCH_1');
    expect(groupEntry).toBeTruthy();
    const groupHandle = groupEntry![1];
    const groupRec = records(dxf1, 'GROUP').find((r) => val(r, 5) === groupHandle)!;
    const memberHandles = vals(groupRec, 340);

    // Reopen once and twice: ZERO loose HATCH-layer primitives outside SUPERHATCH_1.
    const once = reopenDxf(doc);
    const twice = reopenDxf(once);
    for (const reopened of [once, twice]) {
      const groupEntryReopened = Object.entries(reopened.groups ?? {}).find(([, g]) => g.name === 'SUPERHATCH_1');
      expect(groupEntryReopened).toBeTruthy();
      const [gid] = groupEntryReopened!;
      const fillEntities = reopened.entities.filter((e) => e.layer === 'HATCH');
      const ungroupedFill = fillEntities.filter((e) => e.groupId !== gid);
      expect(ungroupedFill).toEqual([]);
      // Must include both the whole INSERTs and the cut edge tiles.
      // Since blok-beskaering-01 a cut tile is saved as a clipped INSERT (SPATIAL_FILTER), not as loose pieces: it comes back
      // as the same clipped block, still in the group.
      expect(fillEntities.filter((e) => e.type === 'insert' && !e.clipPolygon?.length).length).toBe(wholeCount);
      expect(fillEntities.filter((e) => e.type === 'insert' && Boolean(e.clipPolygon?.length)).length).toBe(cutCount);
      expect(fillEntities.length).toBe(wholeCount + cutCount);
      // Boundary polyline outside the fill stays ungrouped.
      const boundary = reopened.entities.find((e) => e.layer === '0');
      expect(boundary?.groupId).toBeUndefined();
    }
    // Every member handle listed in GROUP must also exist as a written entity with an ACAD_REACTORS back-pointer.
    expect(memberHandles.length).toBe(once.entities.filter((e) => e.layer === 'HATCH').length);
    const allEntityRecs = ['INSERT', 'LINE', 'ARC', 'CIRCLE', 'LWPOLYLINE', 'HATCH', 'TEXT'].flatMap((k) => records(dxf1, k));
    const byHandle = new Map(allEntityRecs.map((r) => [val(r, 5)!, r]));
    for (const h of memberHandles) {
      const rec = byHandle.get(h);
      expect(rec, `Missing DXF entity for GROUP member handle ${h}`).toBeTruthy();
      expect(vals(rec!, 330)).toContain(groupHandle);
    }
  });

  it('keeps native and expanded DXF entities inside their group (clipped/dynamic INSERT, bound XREF, LEADER, TABLE, MLINE, ARCTEXT, jogged DIMENSION, REGION)', () => {
    const doc = createBlankDocument('MultiRecordGroups', 'mm');
    const base = makeBaseProps(doc);
    const blk = makeTileBlock('BOX_BLK', 20);
    blk.dynamicParams = [{ id: 'p1', kind: 'flip', name: 'Flip', position: { x: 10, y: 10 }, axis: 'x' }];
    doc.blocks = { ...doc.blocks, [blk.name]: blk };

    const clippedInsert: InsertEntity = {
      ...base,
      id: 'ent_clipped_ins',
      type: 'insert',
      blockName: blk.name,
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      clipPolygon: rectLoop(0, 0, 12, 12),
      groupId: 'g_clipped',
    };
    const dynInsert: InsertEntity = {
      ...base,
      id: 'ent_dyn_ins',
      type: 'insert',
      blockName: blk.name,
      position: { x: 40, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      dynamicValues: { flipX: true },
      groupId: 'g_dyn',
    };
    const boundXref: XrefEntity = {
      ...base,
      id: 'ent_xref',
      type: 'xref',
      name: 'REF1',
      fileName: 'ref1.dxf',
      position: { x: 80, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      opacity: 1,
      loaded: true,
      entities: [
        { ...base, id: 'xr_l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } },
        { ...base, id: 'xr_c1', type: 'circle', center: { x: 5, y: 5 }, radius: 3 },
      ],
      groupId: 'g_xref',
    };
    const leader: LeaderEntity = {
      ...base,
      id: 'ent_leader',
      type: 'leader',
      points: [{ x: 120, y: 0 }, { x: 135, y: 10 }, { x: 150, y: 10 }],
      text: 'NOTE',
      textHeight: 2.5,
      groupId: 'g_leader',
    };
    const table: TableEntity = {
      ...base,
      id: 'ent_table',
      type: 'table',
      position: { x: 170, y: 20 },
      rows: 2,
      cols: 2,
      colWidths: [20, 20],
      rowHeights: [8, 8],
      textHeight: 2.5,
      cells: [['A', 'B'], ['C', 'D']],
      groupId: 'g_table',
    };
    const mline: MLineEntity = {
      ...base,
      id: 'ent_mline',
      type: 'mline',
      points: [{ x: 230, y: 0 }, { x: 260, y: 0 }],
      width: 5,
      justification: 'zero',
      closed: false,
      caps: true,
      groupId: 'g_mline',
    };
    const joggedDim: DimensionEntity = {
      ...base,
      id: 'ent_jogged',
      type: 'dimension',
      dimType: 'jogged',
      p1: { x: 280, y: 0 },
      p2: { x: 300, y: 0 },
      textPos: { x: 295, y: 12 },
      jogPoint: { x: 292, y: 5 },
      groupId: 'g_jogged',
    };
    const arcText: ArcTextEntity = {
      ...base,
      id: 'ent_arctext',
      type: 'arctext',
      center: { x: 305, y: 35 },
      radius: 15,
      startAngle: 0.2,
      endAngle: 2.8,
      text: 'ARC',
      height: 3,
      side: 'convex',
      groupId: 'g_arctext',
    };
    const region: RegionEntity = {
      ...base,
      id: 'ent_region',
      type: 'region',
      loops: [rectLoop(320, 0, 340, 20)],
      fillOpacity: 0.25,
      groupId: 'g_region',
    };
    // Ungrouped clipped insert whose block definition entity has a stray groupId: must NOT join any group.
    const strayBlk: BlockDefinition = {
      name: 'STRAY_BLK',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'stray_line', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 20, y: 0 }, groupId: 'g_clipped' }],
    };
    doc.blocks.STRAY_BLK = strayBlk;
    const ungroupedClipped: InsertEntity = {
      ...base,
      id: 'ent_ungrouped',
      type: 'insert',
      blockName: 'STRAY_BLK',
      position: { x: 360, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      clipPolygon: rectLoop(360, -2, 370, 2),
    };

    // Whole INSERT with ATTRIB inside a group: only the INSERT joins the group, never ATTRIB/SEQEND.
    doc.blocks.ATT_BLK = {
      name: 'ATT_BLK',
      basePoint: { x: 0, y: 0 },
      entities: [{ ...base, id: 'att_l1', type: 'line', p1: { x: 0, y: 0 }, p2: { x: 10, y: 0 } }],
      attDefs: [{ tag: 'TAG1', prompt: 'Tag', defaultValue: 'VAL1', position: { x: 2, y: 2 }, height: 2.5, rotation: 0, align: 'left' }],
    };
    const attInsert: InsertEntity = {
      ...base,
      id: 'ent_att_ins',
      type: 'insert',
      blockName: 'ATT_BLK',
      position: { x: 390, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      attributes: { TAG1: 'A1' },
      groupId: 'g_att',
    };

    doc.entities = [clippedInsert, dynInsert, boundXref, leader, table, mline, joggedDim, arcText, region, attInsert, ungroupedClipped];
    doc.groups = {
      g_clipped: { name: 'ClippedBlk' },
      g_dyn: { name: 'DynBlk' },
      g_xref: { name: 'BoundRef' },
      g_leader: { name: 'LeaderGrp' },
      g_table: { name: 'TableGrp' },
      g_mline: { name: 'MLineGrp' },
      g_jogged: { name: 'JoggedGrp' },
      g_arctext: { name: 'ArcTextGrp' },
      g_region: { name: 'RegionGrp' },
      g_att: { name: 'AttGrp' },
    };

    // Write with xrefsAsBlocks: false so the XREF expands directly into model-space geometry.
    const dxfText = writeDxf(doc, { xrefsAsBlocks: false });
    for (const att of records(dxfText, 'ATTRIB')) {
      expect(att.some((p) => p.code === 102 && p.value === '{ACAD_REACTORS')).toBe(false);
    }
    const reopened = parseDxfWithStats(dxfText, doc.name).doc;
    const groupByName = (name: string) => {
      const entry = Object.entries(reopened.groups ?? {}).find(([, g]) => g.name === name);
      expect(entry, `Missing group ${name}`).toBeTruthy();
      return reopened.entities.filter((e) => e.groupId === entry![0]);
    };

    expect(groupByName('ClippedBlk').length).toBeGreaterThan(1);
    expect(groupByName('DynBlk').length).toBeGreaterThan(1);
    expect(groupByName('BoundRef').length).toBe(2);
    expect(groupByName('LeaderGrp').length).toBeGreaterThan(1);
    expect(groupByName('TableGrp').length).toBeGreaterThan(4);
    expect(groupByName('MLineGrp')).toMatchObject([{ type: 'mline', width: mline.width, points: mline.points }]);
    expect(groupByName('JoggedGrp').length).toBeGreaterThan(1);
    expect(groupByName('ArcTextGrp').length).toBe(3);
    expect(groupByName('RegionGrp').length).toBe(1);
    expect(groupByName('RegionGrp')[0].type).toBe('region');
    expect(groupByName('AttGrp').length).toBe(1);

    // Only the ungrouped clipped insert's 1 line (around x=360..370) should lack a groupId.
    const ungrouped = reopened.entities.filter((e) => !e.groupId);
    expect(ungrouped.length).toBe(1);
    expect((ungrouped[0] as LineEntity).p1.x).toBeCloseTo(360, 4);
  });

  it('preserves group member order when a member expands into multiple DXF records', () => {
    const doc = createBlankDocument('OrderTest', 'mm');
    const base = makeBaseProps(doc);
    doc.blocks.T = makeTileBlock('T', 20);
    const line1: LineEntity = { ...base, id: 'l1', type: 'line', p1: { x: 100, y: 0 }, p2: { x: 110, y: 0 }, groupId: 'g1' };
    const clipped: InsertEntity = {
      ...base,
      id: 'c1',
      type: 'insert',
      blockName: 'T',
      position: { x: 0, y: 0 },
      scaleX: 1,
      scaleY: 1,
      rotation: 0,
      clipPolygon: rectLoop(0, 0, 12, 12),
      groupId: 'g1',
    };
    doc.entities = [line1, clipped];
    // Put clipped BEFORE line1 in explicit group member order.
    doc.groups = { g1: { name: 'Ordered', members: ['c1', 'l1'] } };

    const dxf = writeDxf(doc);
    const dict = rootEntry(dxf, 'ACAD_GROUP')!;
    const [, gHandle] = dictionary(dxf, dict).find(([n]) => n === 'Ordered')!;
    const members = vals(records(dxf, 'GROUP').find((r) => val(r, 5) === gHandle)!, 340);
    const lineHandle = val(records(dxf, 'LINE').find((r) => Number(val(r, 10)) === 100)!, 5)!;
    // All clipped pieces come before l1, so l1 is the LAST handle in the GROUP.
    expect(members.length).toBeGreaterThan(2);
    expect(members[members.length - 1]).toBe(lineHandle);
  });

  it('keeps multiple SUPERHATCH fills in the same drawing as distinct complete groups', () => {
    const { doc: first } = makeSuperHatchDoc('mm');
    const secondBoundary: PolylineEntity = {
      ...makeBaseProps(first),
      id: 'boundary_2',
      type: 'polyline',
      closed: true,
      vertices: rectLoop(100, 0, 148, 35),
    };
    const withSecondBoundary = { ...first, entities: [...first.entities, secondBoundary] };
    const res2 = applySuperHatchFill(
      withSecondBoundary,
      [secondBoundary.vertices],
      { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['TILE_ARC'], spacingX: 0, spacingY: 0, edge: 'cut' },
      {},
    );
    const both = res2.docPatch!(withSecondBoundary);
    const reopened = reopenDxf(both);
    const names = Object.values(reopened.groups ?? {}).map((g) => g.name).sort();
    expect(names).toEqual(['SUPERHATCH_1', 'SUPERHATCH_2']);
    const hatchEntities = reopened.entities.filter((e) => e.layer === 'HATCH');
    expect(hatchEntities.filter((e) => !e.groupId)).toEqual([]);
    const ids = Object.keys(reopened.groups ?? {});
    for (const id of ids) {
      const members = hatchEntities.filter((e) => e.groupId === id);
      expect(members.some((m) => m.type === 'insert' && !m.clipPolygon?.length)).toBe(true);
      // A cut tile stays a clipped INSERT (blok-beskaering-01).
      expect(members.some((m) => m.type === 'insert' && Boolean(m.clipPolygon?.length))).toBe(true);
    }
  });

  it('keeps SUPERHATCH group intact on primary and extra paper-space sheets', () => {
    const { doc } = makeSuperHatchDoc('mm');
    const fillEntities = doc.entities.filter((e) => e.layer === 'HATCH');
    const extraFillGroupId = createId('grp');
    const extraFillEntities = fillEntities.map((e) => ({ ...e, id: createId(), groupId: extraFillGroupId }));

    const sheetDoc: CadDocument = {
      ...doc,
      entities: doc.entities.filter((e) => e.layer !== 'HATCH'),
      groups: {
        ...(doc.groups ?? {}),
        [extraFillGroupId]: { name: 'SUPERHATCH_SHEET2', description: 'Sheet 2 fill' },
      },
      layouts: [
        { ...doc.layouts[0], id: 'sheet1', name: 'Layout1', paperEntities: fillEntities },
        { ...doc.layouts[0], id: 'sheet2', name: 'Layout2', paperEntities: extraFillEntities },
      ],
    };

    const reopened = reopenDxf(sheetDoc);
    const s1 = reopened.layouts.find((l) => l.name === 'Layout1')?.paperEntities ?? [];
    const s2 = reopened.layouts.find((l) => l.name === 'Layout2')?.paperEntities ?? [];
    // Cut tiles stay clipped INSERTs (blok-beskaering-01), so every piece comes back once.
    expect(s1.length).toBe(fillEntities.length);
    expect(s1.filter((e) => e.type === 'insert' && Boolean(e.clipPolygon?.length)).length).toBeGreaterThan(0);
    expect(s1.every((e) => Boolean(e.groupId))).toBe(true);
    expect(new Set(s1.map((e) => e.groupId)).size).toBe(1);
    expect(s2.length).toBe(extraFillEntities.length);
    expect(s2.every((e) => Boolean(e.groupId))).toBe(true);
    expect(new Set(s2.map((e) => e.groupId)).size).toBe(1);
    expect(s1[0].groupId).not.toBe(s2[0].groupId);
  });

  it('keeps a SUPERHATCH inside a BLOCK definition intact without putting block children into ACAD_GROUP', () => {
    const { doc } = makeSuperHatchDoc('mm');
    const fillEntities = doc.entities.filter((e) => e.layer === 'HATCH');
    const base = makeBaseProps(doc);
    const hostDoc: CadDocument = {
      ...doc,
      groups: {},
      blocks: {
        ...doc.blocks,
        TILED_PANEL: { name: 'TILED_PANEL', basePoint: { x: 0, y: 0 }, entities: fillEntities },
      },
      entities: [
        {
          ...base,
          id: 'panel_ins',
          type: 'insert',
          blockName: 'TILED_PANEL',
          position: { x: 10, y: 10 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
        },
      ],
    };

    const dxf = writeDxf(hostDoc);
    expect(records(dxf, 'GROUP')).toEqual([]);
    const reopened = parseDxfWithStats(dxf, 'panel.dxf').doc;
    expect(reopened.entities.length).toBe(1);
    expect(reopened.entities[0].type).toBe('insert');
    const panelBlk = reopened.blocks.TILED_PANEL;
    expect(panelBlk).toBeTruthy();
    expect(panelBlk.entities.length).toBeGreaterThan(fillEntities.length);
    expect(panelBlk.entities.some((e) => e.type === 'insert')).toBe(true);
    expect(panelBlk.entities.some((e) => e.type !== 'insert')).toBe(true);
  });

  it('keeps SUPERHATCH group intact on a locked layer, in inches, and supports single-step Undo', () => {
    for (const units of ['mm', 'in'] as const) {
      const { doc } = makeSuperHatchDoc(units);
      const lockedDoc: CadDocument = {
        ...doc,
        layers: doc.layers.map((l) => (l.name === 'HATCH' ? { ...l, locked: true } : l)),
      };
      const reopened = reopenDxf(lockedDoc);
      expect(reopened.settings.units).toBe(units);
      expect(reopened.layers.find((l) => l.name === 'HATCH')?.locked).toBe(true);
      const fill = reopened.entities.filter((e) => e.layer === 'HATCH');
      expect(fill.length).toBeGreaterThan(0);
      expect(fill.every((e) => Boolean(e.groupId))).toBe(true);
      expect(new Set(fill.map((e) => e.groupId)).size).toBe(1);
    }

    // Undo check: applySuperHatchFill requests pushUndo and leaves the pre-fill document unmutated.
    const blank = createBlankDocument('UndoTest', 'mm');
    blank.blocks.TILE_ARC = makeTileBlock('TILE_ARC', 20);
    const boundary: PolylineEntity = {
      ...makeBaseProps(blank),
      id: 'b1',
      type: 'polyline',
      closed: true,
      vertices: rectLoop(0, 0, 52, 33),
    };
    blank.entities = [boundary];
    const beforeSnapshot = structuredClone(blank);
    const res = applySuperHatchFill(
      blank,
      [boundary.vertices],
      { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['TILE_ARC'], spacingX: 0, spacingY: 0, edge: 'cut' },
      {},
    );
    expect(res.pushUndo).toBe(true);
    const after = res.docPatch!(blank);
    expect(after.entities.length).toBeGreaterThan(1);
    expect(blank).toEqual(beforeSnapshot);
  });
});

describe('DXF export warnings and info notes (Requirement B)', () => {
  const makeGradientDoc = (): CadDocument => {
    const doc = createBlankDocument('GradOnly', 'mm');
    const grad: GradientEntity = {
      ...makeBaseProps(doc),
      id: 'grad1',
      type: 'gradient',
      loops: [rectLoop(0, 0, 40, 25)],
      gradientStyle: 'linear',
      color1: '#0ea5e9',
      color2: '#1e3a8a',
      opacity: 0.85,
      angle: 45,
    };
    doc.entities = [grad];
    return doc;
  };

  it('does not treat GRADIENT as a DXF loss; reports truthfully in info that Desk2D keeps it while other programs see a solid fill', () => {
    const doc = makeGradientDoc();
    const res = inspectDxfExport(doc, 'en') as { notes: string[]; info?: string[]; arrayNotice?: string };
    expect(res.notes).toEqual([]);
    expect(res.arrayNotice).toBeUndefined();
    expect(res.info).toEqual(['Gradients are kept in Desk2D; other programs show a solid fill']);
    expect(res.info!.join(' ')).not.toMatch(/region|outline/i);

    // Round-trip confirms GRADIENT really comes back intact in Desk2D.
    const reopened = parseDxfWithStats(writeDxf(doc), doc.name).doc;
    const g = reopened.entities.find((e): e is GradientEntity => e.type === 'gradient');
    expect(g).toBeTruthy();
    expect(g!.color1.toLowerCase()).toBe('#0ea5e9');
    expect(g!.color2.toLowerCase()).toBe('#1e3a8a');
    expect(g!.angle).toBe(45);
    expect(g!.opacity).toBeCloseTo(0.85, 3);
  });

  it('keeps REGION out of loss notes and reports it separately from GRADIENT', () => {
    const doc = createBlankDocument('RegionOnly', 'mm');
    const reg: RegionEntity = {
      ...makeBaseProps(doc),
      id: 'reg1',
      type: 'region',
      loops: [rectLoop(0, 0, 30, 20)],
      fillOpacity: 0.25,
    };
    doc.entities = [reg];
    const res = inspectDxfExport(doc, 'en') as { notes: string[]; info?: string[] };
    expect(res.notes).toEqual([]);
    expect(res.info).toEqual(['Regions are kept in Desk2D; other programs show a solid fill and outline']);
    expect(res.info!.join(' ')).not.toMatch(/gradient/i);
  });

  it('still reports real losses in notes while keeping GRADIENT in info, and translates both in saveDetail across locales', async () => {
    const doc = makeGradientDoc();
    const leader: LeaderEntity = {
      ...makeBaseProps(doc),
      id: 'ldr1',
      type: 'leader',
      points: [{ x: 0, y: 0 }, { x: 10, y: 10 }],
      text: 'CALLOUT',
      textHeight: 2.5,
    };
    doc.entities = [...doc.entities, leader];
    const res = inspectDxfExport(doc, 'en');
    expect(res.notes).toEqual(['leaders exported as polyline + solid arrowhead + text']);
    expect(res.info).toEqual(['Gradients are kept in Desk2D; other programs show a solid fill']);
    // AC1024 writes native gradient records, so no AC1015 solid-fill info note is needed.
    expect(inspectDxfExport(doc, 'en', 'AC1024').info).toEqual([]);

    const gradInfo = res.info[0];
    for (const lang of ['da', 'de', 'es', 'fr', 'it', 'nl', 'no', 'pl', 'pt', 'sv', 'tr', 'zh'] as const) {
      await loadAppLanguage(lang);
      const translated = saveDetail(gradInfo, lang);
      expect(translated, `saveDetail(${lang}) must translate gradient info`).not.toBe(gradInfo);
      expect(translated).toContain('Desk2D');
      expect(dxfExportNotes([gradInfo], lang)).toBe(translated);
      const translatedLoss = saveDetail(res.notes[0], lang);
      expect(translatedLoss, `saveDetail(${lang}) must translate DXF loss notes`).not.toBe(res.notes[0]);
    }
  });
});

/** Read Store-method (method 0) PKZIP entries produced by createETransmitPackageWithListing. */
function readZipEntries(zip: Uint8Array): Map<string, Uint8Array> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const dec = new TextDecoder();
  const entries = new Map<string, Uint8Array>();
  let pos = 0;
  while (pos + 30 <= zip.byteLength && view.getUint32(pos, true) === 0x04034b50) {
    const compSize = view.getUint32(pos + 18, true);
    const nameLen = view.getUint16(pos + 26, true);
    const extraLen = view.getUint16(pos + 28, true);
    const name = dec.decode(zip.subarray(pos + 30, pos + 30 + nameLen));
    const dataStart = pos + 30 + nameLen + extraLen;
    entries.set(name, zip.subarray(dataStart, dataStart + compSize));
    pos = dataStart + compSize;
  }
  return entries;
}

describe('DWG, eTransmit, cross-drawing Copy/Paste, and beta.38 compatibility (Requirement C)', () => {
  const reopenDwg = async (doc: CadDocument) => (await parseDwg(writeDwgR2000(doc), `${doc.name}.dwg`)).doc;

  it('keeps ALL whole and cut SUPERHATCH edge tiles inside SUPERHATCH_1 in DWG across save and reopen twice (mm, in, locked layer)', async () => {
    for (const units of ['mm', 'in'] as const) {
      const { doc, wholeCount, cutCount } = makeSuperHatchDoc(units);
      const lockedDoc: CadDocument = {
        ...doc,
        layers: doc.layers.map((l) => (l.name === 'HATCH' ? { ...l, locked: true } : l)),
      };
      const once = await reopenDwg(lockedDoc);
      const twice = await reopenDwg(once);
      for (const reopened of [once, twice]) {
        expect(reopened.settings.units).toBe(units);
        expect(reopened.layers.find((l) => l.name === 'HATCH')?.locked).toBe(true);
        const groupEntry = Object.entries(reopened.groups ?? {}).find(([, g]) => g.name === 'SUPERHATCH_1');
        expect(groupEntry).toBeTruthy();
        const [gid] = groupEntry!;
        const fill = reopened.entities.filter((e) => e.layer === 'HATCH');
        expect(fill.filter((e) => e.groupId !== gid)).toEqual([]);
        // Cut tiles stay clipped INSERTs (blok-beskaering-01).
        expect(fill.filter((e) => e.type === 'insert' && !e.clipPolygon?.length).length).toBe(wholeCount);
        expect(fill.filter((e) => e.type === 'insert' && Boolean(e.clipPolygon?.length)).length).toBe(cutCount);
      }
    }
  });

  it('keeps multiple SUPERHATCH fills, sheet fills, and block fills intact in DWG', async () => {
    const { doc: first } = makeSuperHatchDoc('mm');
    const b2: PolylineEntity = {
      ...makeBaseProps(first),
      id: 'b2',
      type: 'polyline',
      closed: true,
      vertices: rectLoop(100, 0, 148, 35),
    };
    const withB2 = { ...first, entities: [...first.entities, b2] };
    const both = applySuperHatchFill(
      withB2,
      [b2.vertices],
      { ...DEFAULT_SUPERHATCH_OPTIONS, items: ['TILE_ARC'], spacingX: 0, spacingY: 0, edge: 'cut' },
      {},
    ).docPatch!(withB2);

    const reopenedMulti = await reopenDwg(both);
    expect(Object.values(reopenedMulti.groups ?? {}).map((g) => g.name).sort()).toEqual(['SUPERHATCH_1', 'SUPERHATCH_2']);
    expect(reopenedMulti.entities.filter((e) => e.layer === 'HATCH' && !e.groupId)).toEqual([]);

    // Primary and extra paper-space sheets in DWG
    const fill1 = first.entities.filter((e) => e.layer === 'HATCH');
    const gid2 = createId('grp');
    const fill2 = fill1.map((e) => ({ ...e, id: createId(), groupId: gid2 }));
    const sheetDoc: CadDocument = {
      ...first,
      entities: first.entities.filter((e) => e.layer !== 'HATCH'),
      groups: { ...(first.groups ?? {}), [gid2]: { name: 'SUPERHATCH_SHEET2' } },
      layouts: [
        { ...first.layouts[0], id: 'l1', name: 'Layout1', paperEntities: fill1 },
        { ...first.layouts[0], id: 'l2', name: 'Layout2', paperEntities: fill2 },
      ],
    };
    const reopenedSheet = await reopenDwg(sheetDoc);
    const s1 = reopenedSheet.layouts.find((l) => l.name === 'Layout1')?.paperEntities ?? [];
    const s2 = reopenedSheet.layouts.find((l) => l.name === 'Layout2')?.paperEntities ?? [];
    // Cut tiles stay clipped INSERTs (blok-beskaering-01), so every piece comes back once.
    expect(s1.length).toBe(fill1.length);
    expect(s1.filter((e) => e.type === 'insert' && Boolean(e.clipPolygon?.length)).length).toBeGreaterThan(0);
    expect(s1.every((e) => Boolean(e.groupId))).toBe(true);
    expect(new Set(s1.map((e) => e.groupId)).size).toBe(1);
    expect(s2.length).toBe(fill2.length);
    expect(s2.every((e) => Boolean(e.groupId))).toBe(true);
    expect(new Set(s2.map((e) => e.groupId)).size).toBe(1);

    // SUPERHATCH inside a BLOCK definition in DWG
    const blockHost: CadDocument = {
      ...first,
      groups: {},
      blocks: {
        ...first.blocks,
        TILED_PANEL: { name: 'TILED_PANEL', basePoint: { x: 0, y: 0 }, entities: fill1 },
      },
      entities: [
        {
          ...makeBaseProps(first),
          id: 'panel_dwg',
          type: 'insert',
          blockName: 'TILED_PANEL',
          position: { x: 10, y: 10 },
          scaleX: 1,
          scaleY: 1,
          rotation: 0,
        },
      ],
    };
    const reopenedBlk = await reopenDwg(blockHost);
    expect(Object.keys(reopenedBlk.groups ?? {})).toEqual([]);
    // Cut tiles inside the block stay clipped INSERTs (blok-beskaering-01), so every piece comes back once, clip kept.
    expect(reopenedBlk.blocks.TILED_PANEL.entities.length).toBe(fill1.length);
    expect(reopenedBlk.blocks.TILED_PANEL.entities.filter((e) => e.type === 'insert' && Boolean(e.clipPolygon?.length)).length)
      .toBe(fill1.filter((e) => e.type === 'insert' && Boolean(e.clipPolygon?.length)).length);
  });

  it('preserves SUPERHATCH_1 in all three files (.dxf, .dwg, .f2d) inside an eTransmit ZIP package', async () => {
    const { doc, wholeCount } = makeSuperHatchDoc('mm');
    const pkg = createETransmitPackageWithListing(doc);
    const entries = readZipEntries(pkg.zip);
    const dxfBytes = entries.get('SuperHatchTest.dxf');
    const dwgBytes = entries.get('SuperHatchTest.dwg');
    const f2dBytes = entries.get('SuperHatchTest.f2d');
    expect(dxfBytes).toBeTruthy();
    expect(dwgBytes).toBeTruthy();
    expect(f2dBytes).toBeTruthy();

    const fromDxf = parseDxfWithStats(new TextDecoder().decode(dxfBytes!), 'SuperHatchTest.dxf').doc;
    const fromDwg = (await parseDwg(dwgBytes!, 'SuperHatchTest.dwg')).doc;
    const fromF2d = deserializeProject(new TextDecoder().decode(f2dBytes!), 'SuperHatchTest.f2d');

    for (const [label, opened] of [['DXF', fromDxf], ['DWG', fromDwg], ['F2D', fromF2d]] as const) {
      const grp = Object.entries(opened.groups ?? {}).find(([, g]) => g.name === 'SUPERHATCH_1');
      expect(grp, `${label}: missing SUPERHATCH_1`).toBeTruthy();
      const fill = opened.entities.filter((e) => e.layer === 'HATCH');
      expect(fill.filter((e) => e.groupId !== grp![0]), `${label}: loose HATCH entities`).toEqual([]);
      expect(fill.filter((e) => e.type === 'insert').length, `${label}: whole insert count`).toBeGreaterThanOrEqual(wholeCount);
    }
  });

  it('keeps whole and cut SUPERHATCH tiles in ONE group when copied and pasted between drawings (mm→mm and mm→in)', async () => {
    const { doc: src, wholeCount, cutCount } = makeSuperHatchDoc('mm');
    const fill = src.entities.filter((e) => e.layer === 'HATCH');
    const srcGroupId = fill[0].groupId!;
    const payload = {
      entities: fill.map((e) => cloneEntity(e)),
      blocks: { TILE_ARC: structuredClone(src.blocks.TILE_ARC) },
      textStyles: [],
      dimStyles: [],
    };

    for (const [units, factor] of [['mm', 1], ['in', 1 / 25.4]] as const) {
      const scaled = scalePayloadForUnits(payload, factor);
      const pasted = cloneEntitySetWithRemap(scaled.entities, (e) => translateEntity(cloneEntity(e, false), 10, 5));
      expect(pasted.length).toBe(wholeCount + cutCount);
      const pastedGroupIds = new Set(pasted.map((e) => e.groupId));
      expect(pastedGroupIds.size).toBe(1);
      const pastedGid = [...pastedGroupIds][0]!;
      expect(pastedGid).toBeTruthy();
      expect(pastedGid).not.toBe(srcGroupId);
      // Cut tiles retained translated+scaled clipPolygon.
      expect(pasted.filter((e): e is InsertEntity => e.type === 'insert' && Boolean(e.clipPolygon?.length)).length).toBe(cutCount);

      const target = createBlankDocument(`Target_${units}`, units);
      target.blocks = { ...target.blocks, ...scaled.blocks };
      target.layers = [...target.layers, src.layers.find((l) => l.name === 'HATCH')!];
      target.entities = pasted;

      // Both DXF and DWG saves of the pasted target drawing keep all whole + cut pieces in one group.
      const fromDxf = reopenDxf(target);
      const fromDwg = await reopenDwg(target);
      for (const opened of [fromDxf, fromDwg]) {
        const hatchEnts = opened.entities.filter((e) => e.layer === 'HATCH');
        // Cut tiles stay clipped INSERTs (blok-beskaering-01), so every piece comes back once.
        expect(hatchEnts.length).toBe(wholeCount + cutCount);
        expect(hatchEnts.filter((e) => e.type === 'insert' && Boolean(e.clipPolygon?.length)).length).toBe(cutCount);
        expect(hatchEnts.every((e) => Boolean(e.groupId))).toBe(true);
        expect(new Set(hatchEnts.map((e) => e.groupId)).size).toBe(1);
      }
    }
  });

  it('opens a legacy beta.38-style DXF (where cut tiles lacked group reactors) without losing any geometry or group membership', () => {
    const { doc, wholeCount } = makeSuperHatchDoc('mm');
    // Simulate a beta.38 DXF where only whole INSERTs were listed in SUPERHATCH_1 and cut primitives had no reactor.
    const currentDxf = writeDxf(doc);
    const dict = rootEntry(currentDxf, 'ACAD_GROUP')!;
    const [, gHandle] = dictionary(currentDxf, dict).find(([n]) => n === 'SUPERHATCH_1')!;
    const insertHandles = new Set(records(currentDxf, 'INSERT').map((r) => val(r, 5)!));
    const lines = currentDxf.split('\n');
    const out: string[] = [];
    let inGroupRec = false;
    let curRecordKind = '';
    for (let i = 0; i + 1 < lines.length; i += 2) {
      const code = lines[i].trim();
      const value = lines[i + 1].trim();
      if (code === '0') {
        curRecordKind = value;
        inGroupRec = value === 'GROUP';
      }
      // Strip non-INSERT 340 members from GROUP and strip group reactors from non-INSERT entities to mirror beta.38.
      if (inGroupRec && code === '340' && !insertHandles.has(value)) continue;
      if (curRecordKind !== 'INSERT' && curRecordKind !== 'GROUP' && code === '102' && value === '{ACAD_REACTORS' && lines[i + 2]?.trim() === '330' && lines[i + 3]?.trim() === gHandle) {
        i += 4; // skip 330 <gHandle> and 102 }
        continue;
      }
      out.push(lines[i], lines[i + 1]);
    }
    const beta38Dxf = out.join('\n');
    const opened = parseDxfWithStats(beta38Dxf, 'beta38.dxf').doc;
    const totalEntities = opened.entities.length;
    const wholeGrouped = opened.entities.filter((e) => e.type === 'insert' && Boolean(e.groupId)).length;
    expect(wholeGrouped).toBe(wholeCount);
    // Re-saving preserves at least every entity and every group membership (never worse than beta.38).
    const resaved = reopenDxf(opened);
    expect(resaved.entities.length).toBe(totalEntities);
    expect(resaved.entities.filter((e) => e.type === 'insert' && Boolean(e.groupId)).length).toBe(wholeCount);
  });
});
